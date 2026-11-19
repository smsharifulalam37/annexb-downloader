// Service worker: catches downloads and hands them to the desktop app through the native
// messaging host. A download is never lost: it is paused while the app decides, cancelled
// only if the app takes it, and resumed in the browser otherwise.

const HOST = "app.dm.desktop";

// Used until the app tells us its own list (from its categories).
const DEFAULT_EXTENSIONS = [
  "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst", "iso", "cab",
  "exe", "msi", "msix", "appx", "apk", "dmg", "deb", "rpm",
  "mp3", "flac", "wav", "aac", "m4a", "ogg", "opus",
  "mp4", "mkv", "avi", "mov", "webm", "wmv", "flv", "m4v",
  "pdf", "epub", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "bin", "img",
];

const DEFAULT_SETTINGS = { enabled: true, disabledSites: [] };

// The last few hand-offs and what the app said, for the popup and for debugging.
const recent = [];

// ---------------------------------------------------------------- native port

let port = null;
let nextId = 1;
const pending = new Map();

function connect() {
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener((msg) => {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
    }
  });
  port.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message ?? "the app disconnected";
    port = null;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ type: "error", message });
    }
    pending.clear();
  });
}

/** Send one message to the app. Never throws: failures come back as {type: "error"}. */
function call(msg, timeoutMs = 25000) {
  return new Promise((resolve) => {
    try {
      if (!port) connect();
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ type: "error", message: "the app didn't answer in time" });
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      port.postMessage({ id, ...msg });
    } catch (e) {
      resolve({ type: "error", message: String(e?.message ?? e) });
    }
  });
}

// ---------------------------------------------------------------- settings

async function settings() {
  const s = await chrome.storage.local.get(["enabled", "disabledSites", "catchExtensions"]);
  return {
    enabled: s.enabled ?? DEFAULT_SETTINGS.enabled,
    disabledSites: s.disabledSites ?? DEFAULT_SETTINGS.disabledSites,
    catchExtensions: s.catchExtensions?.length ? s.catchExtensions : DEFAULT_EXTENSIONS,
  };
}

/** Ask whether the app is running, without starting it. If it is, refresh its settings. */
async function status() {
  const pong = await call({ type: "ping" }, 4000);
  if (pong.type === "error") {
    const notInstalled = /not found|not registered|specified native messaging host/i.test(pong.message);
    return { state: notInstalled ? "not-installed" : "error", message: pong.message };
  }
  if (!pong.running) return { state: "not-running" };
  const hello = await call({ type: "hello", extVersion: chrome.runtime.getManifest().version, browser: navigator.userAgent }, 4000);
  if (hello.type === "hello" && hello.catchExtensions?.length) {
    await chrome.storage.local.set({ catchExtensions: hello.catchExtensions });
  }
  return { state: "running", appVersion: hello.appVersion };
}

// ---------------------------------------------------------------- helpers

const hostOf = (u) => {
  try { return new URL(u).hostname; } catch { return ""; }
};

function extOf(nameOrUrl) {
  if (!nameOrUrl) return "";
  let path = nameOrUrl;
  try { path = new URL(nameOrUrl).pathname; } catch { /* a plain file name */ }
  const last = decodeURIComponent(path.split(/[\\/]/).pop() ?? "");
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : "";
}

const baseName = (p) => (p ? p.split(/[\\/]/).pop() : null) || null;

async function cookiesFor(url) {
  try {
    const list = await chrome.cookies.getAll({ url });
    return list.length ? list.map((c) => `${c.name}=${c.value}`).join("; ") : null;
  } catch {
    return null;
  }
}

function siteDisabled(s, ...urls) {
  return urls.some((u) => {
    const h = hostOf(u);
    return h && s.disabledSites.some((d) => h === d || h.endsWith("." + d));
  });
}

// ---------------------------------------------------------------- Ctrl / Alt + click

const OVERRIDE_MS = 15000;

/** Remember "force" (Ctrl) or "skip" (Alt) for a link for a few seconds. Kept in session
 *  storage so it survives the service worker being restarted between click and download. */
async function setOverride(url, mode) {
  const { overrides = {} } = await chrome.storage.session.get("overrides");
  const now = Date.now();
  for (const [k, v] of Object.entries(overrides)) if (now - v.at > OVERRIDE_MS) delete overrides[k];
  overrides[url] = { mode, at: now };
  await chrome.storage.session.set({ overrides });
}

async function takeOverride(...urls) {
  const { overrides = {} } = await chrome.storage.session.get("overrides");
  for (const u of urls.filter(Boolean)) {
    const o = overrides[u];
    if (o && Date.now() - o.at <= OVERRIDE_MS) {
      delete overrides[u];
      await chrome.storage.session.set({ overrides });
      return o.mode;
    }
  }
  return null;
}

/** override: "force" catches any file type, "skip" never catches. */
async function shouldCatch(item, s, override = null) {
  if (override === "skip") return false;
  if (!s.enabled || item.incognito) return false;
  if (item.byExtensionId === chrome.runtime.id) return false; // our own fallback re-download
  if (item.state !== "in_progress") return false;
  const url = item.finalUrl || item.url;
  if (!/^https?:/i.test(url)) return false; // blob:, data:, file: stay in the browser
  if (override === "force") return true; // Ctrl+click: even a site switched off, any type
  if (siteDisabled(s, url, item.referrer)) return false;
  const ext = extOf(item.filename) || extOf(url);
  if (ext) return s.catchExtensions.includes(ext);
  // No extension in the name: hand over anything that isn't a web page.
  return !/^text\/html/i.test(item.mime ?? "");
}

// ---------------------------------------------------------------- catching downloads

// A small or fast file can finish in the browser before our pause lands. Track each
// download's state from change events (downloads.search isn't reliable in every browser).
const finished = new Set();
chrome.downloads.onChanged.addListener((d) => {
  if (d.state?.current === "complete") finished.add(d.id);
});

chrome.downloads.onCreated.addListener(async (item) => {
  const s = await settings();
  const override = await takeOverride(item.url, item.finalUrl);
  if (!(await shouldCatch(item, s, override))) return;

  // Hold it while the app decides, so nothing is downloaded twice.
  const steps = [];
  const attempt = async (name, p) => { try { await p; steps.push(name); } catch (e) { steps.push(`${name} failed: ${e?.message ?? e}`); } };
  await attempt("pause", chrome.downloads.pause(item.id));
  if (item.state === "complete" || finished.has(item.id)) return; // the browser already has it
  const url = item.finalUrl || item.url;
  const reply = await call({
    type: "catch",
    url: item.url,
    finalUrl: item.finalUrl && item.finalUrl !== item.url ? item.finalUrl : null,
    fileName: baseName(item.filename),
    size: item.totalBytes > 0 ? item.totalBytes : item.fileSize > 0 ? item.fileSize : null,
    mime: item.mime || null,
    referrer: item.referrer || null,
    userAgent: navigator.userAgent,
    cookies: await cookiesFor(url),
    incognito: false,
  });

  const entry = { at: Date.now(), url, id: item.id, reply, steps };
  recent.push(entry);
  if (recent.length > 20) recent.shift();
  if (reply.type === "accepted") {
    await attempt("cancel", chrome.downloads.cancel(item.id));
    // It finished in the browser while the app was deciding: the app has it now, so remove
    // the browser's copy instead of leaving a duplicate in the Downloads folder.
    // the completion event can land just after our cancel: give it a moment
    for (let i = 0; i < 10 && !finished.has(item.id); i++) await new Promise((r) => setTimeout(r, 100));
    if (finished.has(item.id)) await attempt("removeFile", chrome.downloads.removeFile(item.id));
    await attempt("erase", chrome.downloads.erase({ id: item.id }));
    finished.delete(item.id);
  } else {
    // Declined, app missing, or an error: the browser carries on as if we weren't here.
    await chrome.downloads.resume(item.id).catch(() => {});
    if (reply.type === "error") console.warn("Annexb Downloader:", reply.message);
  }
});

// ---------------------------------------------------------------- right-click menu

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "dm-link", title: "Download with Annexb Downloader", contexts: ["link"] });
    chrome.contextMenus.create({ id: "dm-selection", title: "Download all links in the selection", contexts: ["selection"] });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "dm-link" && info.linkUrl) {
    if (!/^https?:/i.test(info.linkUrl)) return;
    await call({
      type: "catch",
      url: info.linkUrl,
      referrer: info.pageUrl ?? null,
      tabUrl: info.pageUrl ?? null,
      userAgent: navigator.userAgent,
      cookies: await cookiesFor(info.linkUrl),
    });
  }
  if (info.menuItemId === "dm-selection" && tab?.id != null) {
    let urls = [];
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: info.frameId != null ? [info.frameId] : undefined },
        func: () => {
          const sel = getSelection();
          const out = new Set();
          for (const a of document.querySelectorAll("a[href]")) {
            if (sel && sel.containsNode(a, true) && /^https?:/i.test(a.href)) out.add(a.href);
          }
          return [...out];
        },
      });
      urls = res?.result ?? [];
    } catch (e) {
      console.warn("Annexb Downloader: can't read links on this page", e);
    }
    if (!urls.length) return;
    // Cookies only when every link is on one site; never send one site's cookies to another.
    const hosts = new Set(urls.map(hostOf));
    const cookies = hosts.size === 1 ? await cookiesFor(urls[0]) : null;
    await call({ type: "catchLinks", urls, referrer: info.pageUrl ?? null, userAgent: navigator.userAgent, cookies });
  }
});

// ---------------------------------------------------------------- popup

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg?.cmd === "modifier" && msg.url) {
      await setOverride(msg.url, msg.mode === "skip" ? "skip" : "force");
      sendResponse({ ok: true });
    } else if (msg?.cmd === "status") sendResponse({ ...(await status()), settings: await settings() });
    else if (msg?.cmd === "set") {
      await chrome.storage.local.set(msg.values);
      sendResponse({ ok: true, settings: await settings() });
    }
  })();
  return true; // async reply
});

// Exposed for the end-to-end test page and the console.
globalThis.__dm = { shouldCatch, extOf, settings, status, call, recent, setOverride, takeOverride };
