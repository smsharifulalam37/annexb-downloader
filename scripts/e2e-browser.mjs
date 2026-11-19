// End-to-end test of the browser hand-off, in a real Edge or Chrome:
//   extension catches a download -> dm-host -> app -> catch window -> Start -> engine
//
//   node scripts/e2e-browser.mjs [path-to-browser.exe]
//
// Needs debug builds (cargo build -p dm-core --bins -p dm-ipc -p dm-app) and the UI dev
// server on :1420 (debug builds load the UI from it). The browser runs with a throwaway
// profile; your own profile is never touched. Downloads land in your Downloads folder and
// are deleted again at the end.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dbg = join(root, "target", "debug");
const browserExe = process.argv[2] ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const EXT_ID = "phmmcfldpfikmoefibaafjbldaefclme";
const SERVER_PORT = 8799, FAST_PORT = 8800, BROWSER_PORT = 9322, APP_PORT = 9323;
const FILE = "e2e-sample.zip";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("•", ...a);
const children = [];
let failed = false;
const check = (ok, what, detail = "") => {
  console.log(ok ? "  PASS" : "  FAIL", what, detail ? `(${detail})` : "");
  if (!ok) failed = true;
  return ok;
};

async function waitFor(fn, what, ms = 20000, every = 250) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`);
}

async function json(url) {
  const r = await fetch(url);
  return r.json();
}

/** Minimal CDP client over one target's websocket. */
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { res, rej } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    waiting.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expression, userGesture = false) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

function run(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  children.push(p);
  return p;
}

const profile = mkdtempSync(join(tmpdir(), "dm-e2e-profile-"));
// files the browser itself saves land here; anything new named e2e-* is removed at the end
const downloadsRoot = join(homedir(), "Downloads");
const rootAtStart = new Set(readdirSync(downloadsRoot));
let appMain;

try {
  for (const exe of ["dm-app.exe", "dm-host.exe", "dm-testserver.exe"]) {
    if (!existsSync(join(dbg, exe))) throw new Error(`missing ${exe}: run the debug builds first`);
  }
  await waitFor(() => fetch("http://localhost:1420/").then((r) => r.ok), "the UI dev server on :1420", 3000).catch(() => {
    throw new Error("start the UI dev server first: npm --prefix app run dev");
  });

  // 1. test server with a 24 MB file, logging every request
  const src = join(root, "testdata", "e2e", FILE);
  // Throttled like a real site (4 MB/s per connection), so the browser is still downloading
  // when the extension pauses it. A second, unthrottled server with a 1 MB file covers the
  // case where the browser finishes before the pause lands.
  const server = run(join(dbg, "dm-testserver.exe"), [src, "--port", String(SERVER_PORT), "--make-mb", "24", "--rate-kbps", "4096", "--log"]);
  const fastLog = [];
  const fast = run(join(dbg, "dm-testserver.exe"), [join(root, "testdata", "e2e", "e2e-fast.bin"), "--port", String(FAST_PORT), "--make-mb", "1"]);
  fast.stdout.on("data", (d) => fastLog.push(...d.toString().split(/\r?\n/).filter(Boolean)));
  const serverLog = [];
  server.stdout.on("data", (d) => serverLog.push(...d.toString().split(/\r?\n/).filter(Boolean)));
  await waitFor(() => serverLog.some((l) => l.startsWith("serving")), "the test server");
  await waitFor(() => fastLog.some((l) => l.startsWith("serving")), "the fast test server");
  log("test server up");

  // 2. the app, in the background, with WebView2 remote debugging so we can press buttons.
  // A previous run's WebView2 processes must be gone first, or the new app joins a dying one.
  const { execSync } = await import("node:child_process");
  const leftovers = () => Number(execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${join(root, "scripts", "e2e-leftovers.ps1")}"`).toString().trim());
  await waitFor(() => leftovers() === 0, "the previous app run to exit", 30000, 1000);
  run(join(dbg, "dm-app.exe"), ["--background"], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${APP_PORT}` },
  });
  const appTargets = () => json(`http://127.0.0.1:${APP_PORT}/json/list`);
  const mainTarget = await waitFor(async () => (await appTargets()).find((t) => t.type === "page"), "the app's main webview", 40000);
  appMain = await cdp(mainTarget.webSocketDebuggerUrl);
  await waitFor(() => appMain.evaluate("!!window.__TAURI_INTERNALS__"), "the app UI to load");
  log("app running in the background");
  const invoke = (cmd, args = {}) => appMain.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  // clear earlier runs of this test
  const old = (await invoke("list_downloads")).filter((d) => d.fileName.startsWith("e2e-sample"));
  if (old.length) await invoke("delete_downloads", { ids: old.map((d) => d.id), deleteFiles: true });

  // 3. the browser with a throwaway profile and the unpacked extension
  run(browserExe, [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${BROWSER_PORT}`,
    `--load-extension=${join(root, "extension")}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "about:blank",
  ]);
  await waitFor(() => json(`http://127.0.0.1:${BROWSER_PORT}/json/version`), "the browser");
  const sw = await waitFor(async () => (await json(`http://127.0.0.1:${BROWSER_PORT}/json/list`)).find((t) => t.type === "service_worker" && t.url.includes(EXT_ID)), "the extension's service worker", 15000)
    .catch(() => { throw new Error("the browser didn't load the unpacked extension (--load-extension may be disabled in this browser build)"); });
  check(true, "extension loaded with the fixed ID", EXT_ID);
  // The worker can restart right after install; reconnect until its script has run.
  const ext = await waitFor(async () => {
    const t = (await json(`http://127.0.0.1:${BROWSER_PORT}/json/list`)).find((x) => x.type === "service_worker" && x.url.includes(EXT_ID));
    const c = await cdp(t.webSocketDebuggerUrl);
    if (await c.evaluate("typeof __dm !== 'undefined'")) return c;
    c.close();
    return null;
  }, "the extension's service worker to start", 15000, 500);
  void sw;

  // popup status: app running, through the real dm-host
  const status = await ext.evaluate("__dm.status()");
  check(status.state === "running", "extension sees the app through dm-host", JSON.stringify(status));

  // 4. a cookie for the site, then a real download link
  const page = (await json(`http://127.0.0.1:${BROWSER_PORT}/json/list`)).find((t) => t.type === "page");
  const tab = await cdp(page.webSocketDebuggerUrl);
  await tab.send("Network.enable");
  await tab.send("Network.setCookie", { name: "session", value: "e2e-123", url: `http://127.0.0.1:${SERVER_PORT}/` });
  await tab.send("Page.enable");
  // A page with a link, clicked with a real mouse event, as a person would.
  await tab.send("Page.navigate", { url: `http://127.0.0.1:${SERVER_PORT}/page.html` });
  await waitFor(() => tab.evaluate("!!document.getElementById('dl')"), "the test page");
  // Clicked from inside the page with a user gesture: the browser treats it like a person's
  // click (synthetic mouse events miss when the window hasn't drawn yet).
  await tab.evaluate("document.getElementById('dl').click()", true);
  log("clicked a download link in the browser");

  // 5. the catch window opens in the app; press Start
  const catchTarget = await waitFor(async () => (await appTargets()).find((t) => t.type === "page" && t.title === "New download"), "the catch window", 25000)
    .catch(async (e) => {
      console.log("  -- diagnostics --");
      console.log("  server requests:", serverLog.filter((l) => !l.startsWith("serving")));
      console.log("  browser downloads:", JSON.stringify(await ext.evaluate("chrome.downloads.search({}).then(l => l.map(d => ({url: d.url, state: d.state, paused: d.paused, mime: d.mime, filename: d.filename, error: d.error})))")));
      console.log("  app targets:", JSON.stringify((await appTargets()).map((t) => [t.type, t.title, t.url])));
      console.log("  extension hand-offs:", JSON.stringify(await ext.evaluate("__dm.recent")));
      console.log("  app windows:", JSON.stringify(await appMain.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|get_all_windows').catch(e => String(e))")));
      console.log("  tab url:", await tab.evaluate("location.href").catch((x) => x.message));
      throw e;
    });
  check(true, "catch window opened");
  const win = await cdp(catchTarget.webSocketDebuggerUrl);
  const shown = await waitFor(() => win.evaluate(`(() => {
      const name = document.querySelector("input")?.value;
      const start = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Start download"));
      return name && start && !start.disabled ? { name, text: document.body.innerText } : null;
    })()`), "the catch window to be ready");
  check(shown.name === FILE, "catch window shows the file name", shown.name);
  check(/24\.0 MB/.test(shown.text), "catch window shows the size");
  check(!/session|e2e-123/.test(shown.text), "cookies are not shown in the window");
  await win.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Start download")).click()`);
  log("pressed Start download");

  // 6. the engine downloads it
  const done = await waitFor(async () => (await invoke("list_downloads")).find((d) => d.url.endsWith(`/files/${FILE}`) && d.source === "browser" && d.status === "done"), "the download to finish", 60000)
    .catch(async (e) => {
      console.log("  -- diagnostics --");
      console.log("  app rows:", JSON.stringify((await invoke("list_downloads")).filter((d) => d.url.includes("e2e-sample")).map((d) => ({ name: d.fileName, status: d.status, err: d.errorText, got: d.downloadedBytes, size: d.sizeBytes, dir: d.saveDir }))));
      console.log("  last server lines:", serverLog.slice(-6));
      console.log("  catch window text:", await win.evaluate("document.body.innerText").catch((x) => x.message));
      throw e;
    });
  check(done.fileName === FILE, "saved under the browser's file name", done.fileName);
  const path = join(done.saveDir, done.fileName);
  const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
  check(sha(path) === sha(src), "file is byte-for-byte identical", path);
  check(/\\Compressed$/.test(done.saveDir), "sorted into the Compressed folder", done.saveDir);

  // 6b. the "Download complete" window (S05) appears; close it
  const doneWin = await waitFor(async () => (await appTargets()).find((t) => t.type === "page" && t.title === "Download complete"), "the Download complete window", 10000).catch(() => null);
  check(!!doneWin, "Download complete window appeared");
  if (doneWin) {
    const w = await cdp(doneWin.webSocketDebuggerUrl);
    const txt = await w.evaluate("document.body.innerText");
    check(txt.includes(FILE), "it names the file");
    await w.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Close").click()`).catch(() => {});
    w.close();
    await waitFor(async () => !(await appTargets()).some((t) => t.title === "Download complete"), "the window to close", 5000);
  }

  // 7. the request carried the browser's cookie and referrer handling; ranges were used
  const gets = serverLog.filter((l) => l.startsWith("GET"));
  check(gets.some((l) => l.includes("cookie=session=e2e-123") && l.includes("range=bytes=")), "engine sent the browser's cookie on ranged requests", `${gets.length} requests`);
  check(gets.filter((l) => l.includes("range=bytes=")).length >= 8, "used several connections");

  console.log("  hand-off steps:", JSON.stringify(await ext.evaluate("__dm.recent.map(r => [r.id, r.reply.type, r.steps])")));
  // 8. the browser's own copy was cancelled and removed
  const items = await ext.evaluate(`chrome.downloads.search({}).then((l) => l.filter((d) => d.url.includes("${FILE}")).map((d) => d.state))`);
  check(items.length === 0, "browser's own download was cancelled and erased", JSON.stringify(items));

  // 9. a non-matching type stays in the browser (.html page is not a download)
  const decide = await ext.evaluate(`__dm.shouldCatch({ url: "https://x.test/notes.txt", state: "in_progress", mime: "text/plain" }, { enabled: true, disabledSites: [], catchExtensions: ["zip"] })`);
  check(decide === false, "files not on the catch list stay in the browser");
  const decide2 = await ext.evaluate(`__dm.shouldCatch({ url: "https://x.test/a.zip", state: "in_progress", referrer: "https://x.test/" }, { enabled: true, disabledSites: ["x.test"], catchExtensions: ["zip"] })`);
  check(decide2 === false, "a site switched off in the popup stays in the browser");

  // 10. "Download all links in the selection" path: several links at once
  const links = [1, 2, 3].map((n) => `http://127.0.0.1:${SERVER_PORT}/files/e2e-sample-${n}.zip`);
  const r = await ext.evaluate(`__dm.call({ type: "catchLinks", urls: ${JSON.stringify(links)}, referrer: "http://127.0.0.1:${SERVER_PORT}/" })`);
  check(r.type === "accepted", "batch of links accepted");
  const added = await waitFor(async () => {
    const l = (await invoke("list_downloads")).filter((d) => /e2e-sample-\d/.test(d.url));
    return l.length === 3 ? l : null;
  }, "3 batch downloads in the list");
  check(added.every((d) => d.status === "queued" && d.source === "batch"), "batch links added as 'download later'");

  // 11/12. Ctrl and Alt + click. The content script sees the modified click (here the page
  // stops the click itself, since a scripted Alt/Ctrl-click doesn't start a download); then a
  // plain click on the same link starts it, as the browser would have.
  const modClick = async (href, mods) => {
    // a fresh page each time: browsers hold back several downloads from one page
    // ("this site wants to download multiple files"), which would block the test
    await tab.send("Page.navigate", { url: `http://127.0.0.1:${SERVER_PORT}/page.html?${Date.now()}` });
    await waitFor(() => tab.evaluate("document.readyState === 'complete' && !!document.getElementById('dl')"), "the test page");
    await tab.evaluate(`(() => {
      const a = document.createElement("a"); a.href = ${JSON.stringify(href)}; a.textContent = "x"; document.body.append(a);
      a.addEventListener("click", (e) => { if (e.altKey || e.ctrlKey) e.preventDefault(); });
      a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ${mods} }));
      window.__last = a;
    })()`, true);
    const seen = await waitFor(async () => {
      const { overrides = {} } = await ext.evaluate("chrome.storage.session.get('overrides')");
      return overrides[href]?.mode ?? null;
    }, "the content script to report the click", 5000).catch(() => null);
    await tab.evaluate("window.__last.click()", true);
    return seen;
  };
  // The browser saves into the Downloads folder (Edge doesn't list these in downloads.search
  // for this profile), so look there for its copies, and delete them afterwards.
  const dlRoot = join(homedir(), "Downloads");
  const rootFiles = () => new Set(readdirSync(dlRoot).filter((n) => n.startsWith("e2e-")));
  const newRootFiles = (before) => [...rootFiles()].filter((n) => !before.has(n));
  const rootBefore = rootFiles();
  const altSeen = await modClick(`http://127.0.0.1:${SERVER_PORT}/files/e2e-alt.zip`, "altKey: true");
  check(altSeen === "skip", "content script reports Alt+click", String(altSeen));
  const altSaved = await waitFor(() => { const n = newRootFiles(rootBefore); return n.length ? n : null; }, "the browser to save the Alt+click file", 15000).catch(() => []);
  const altCatch = (await appTargets()).some((t) => t.title === "New download");
  const altItems = altSaved;
  if (!check(!altCatch && altSaved.length === 1, "Alt+click leaves a listed type (.zip) to the browser (it saved it itself)", altSaved.join(", "))) {
    console.log("  -- diagnostics --");
    console.log("  whole-file requests:", serverLog.filter((l) => l.startsWith("GET") && l.includes("range=-")));
    console.log("  hand-offs:", JSON.stringify(await ext.evaluate("__dm.recent.map(r => [r.url, r.reply.type])")));
    console.log("  browser downloads:", JSON.stringify(await ext.evaluate("chrome.downloads.search({}).then(l => l.map(d => [d.url, d.state, d.error, d.filename]))")));
  }
  for (const n of altItems) rmSync(join(dlRoot, n), { force: true });

  const plain = await ext.evaluate(`__dm.shouldCatch({ url: "http://127.0.0.1/files/x.dat", state: "in_progress" }, { enabled: true, disabledSites: [], catchExtensions: ["zip"] })`);
  check(plain === false, ".dat isn't caught normally");
  const ctrlSeen = await modClick(`http://127.0.0.1:${FAST_PORT}/files/e2e-ctrl.dat`, "ctrlKey: true"); // fast: the browser finishes first
  check(ctrlSeen === "force", "content script reports Ctrl+click", String(ctrlSeen));
  const ctrlWin = await waitFor(async () => (await appTargets()).find((t) => t.type === "page" && t.title === "New download"), "a catch window after Ctrl+click", 15000).catch(() => null);
  check(!!ctrlWin, "Ctrl+click hands a type that isn't listed (.dat) to the app");
  if (ctrlWin) {
    const w = await cdp(ctrlWin.webSocketDebuggerUrl);
    await waitFor(() => w.evaluate(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel")`), "the Cancel button", 10000).catch(() => {});
    await w.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel").click()`).catch(() => {});
    w.close();
  }
  await sleep(3000);
  const ctrlLeft = newRootFiles(rootFiles() && rootBefore).filter((n) => !altItems.includes(n));
  check(ctrlLeft.length === 0, "the browser didn't keep its own copy of the Ctrl+click download", ctrlLeft.join(", "));
  for (const n of ctrlLeft) rmSync(join(dlRoot, n), { force: true });

  // 13. S04 progress window in the real app. A 4 MB/s cap keeps it running long enough to see.
  const before13 = await invoke("settings_get");
  await invoke("settings_set", { settings: { ...before13, speedLimitKbps: 4096, speedLimitOn: true } });
  const pageTargets = async () => (await appTargets()).filter((t) => t.type === "page" && t.id !== mainTarget.id);
  const queuedItem = (await invoke("list_downloads")).find((d) => /e2e-sample-1/.test(d.url));
  await invoke("show_progress", { id: queuedItem.id });
  const progT = await waitFor(async () => (await pageTargets()).find((t) => /e2e-sample/.test(t.title)), "the progress window", 10000).catch(() => null);
  check(!!progT, "Show progress opens a window for that download", progT?.title);
  if (progT) {
    const pw = await cdp(progT.webSocketDebuggerUrl);
    await waitFor(() => pw.evaluate(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Resume")`), "its Resume button");
    await pw.evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Resume").click()`);
    const liveText = await waitFor(() => pw.evaluate(`/MB\\/s/.test(document.body.innerText) && document.querySelectorAll("[role=img] > div").length > 1 ? document.body.innerText : null`), "live speed and segments", 15000).catch(() => null);
    check(!!liveText, "it shows live speed and the segments");
    const closed = await waitFor(async () => !(await appTargets()).some((t) => t.id === progT.id), "the window to close when done", 30000).then(() => true).catch(() => false);
    check(closed, "it closes itself when the file is done");
    pw.close();
  }
  // automatic: one window per download you start yourself
  await invoke("settings_set", { settings: { ...before13, speedLimitKbps: 4096, speedLimitOn: true, showProgressWindow: true, showDoneDialog: false } });
  const auto = await invoke("add_download", { req: { url: `http://127.0.0.1:${SERVER_PORT}/files/e2e-auto.zip`, fileName: "e2e-auto.zip", start: true } });
  const autoT = await waitFor(async () => (await pageTargets()).find((t) => /e2e-auto/.test(t.title)), "an automatic progress window", 10000).catch(() => null);
  check(!!autoT, "with the option on, a started download opens its own window");
  await waitFor(async () => (await invoke("get_download", { id: auto.id })).download.status === "done", "the automatic one to finish", 30000).catch(() => {});
  await invoke("settings_set", { settings: before13 });

  // clean up what the test added
  const mine = (await invoke("list_downloads")).filter((d) => d.url.includes(`:${SERVER_PORT}/files/e2e-`));
  await invoke("delete_downloads", { ids: mine.map((d) => d.id), deleteFiles: true });
  check(!existsSync(path), "test download deleted again");
  ext.close(); tab.close(); win.close();
} catch (e) {
  console.log("  FAIL", e.message);
  failed = true;
} finally {
  // remove whatever this run added, even after a failure
  try {
    const invoke = (cmd, args = {}) => appMain.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
    const within = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new Error("cleanup timed out"); })]);
    const mine = (await within(invoke("list_downloads"), 5000)).filter((d) => d.url.includes(`:${SERVER_PORT}/files/e2e-`));
    if (mine.length) await within(invoke("delete_downloads", { ids: mine.map((d) => d.id), deleteFiles: true }), 10000);
  } catch { /* app already gone */ }
  for (const n of readdirSync(downloadsRoot)) {
    if (n.startsWith("e2e-") && !rootAtStart.has(n)) rmSync(join(downloadsRoot, n), { force: true });
  }
  appMain?.close();
  for (const c of children) {
    try { c.kill(); } catch { /* already gone */ }
  }
  await sleep(1500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold a file */ }
  console.log(failed ? "\nE2E FAILED" : "\nE2E PASSED");
  process.exit(failed ? 1 : 0);
}
