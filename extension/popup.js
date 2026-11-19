const $ = (id) => document.getElementById(id);

const STATES = {
  running: { dot: "ok", text: "Connected to the app" },
  "not-running": { dot: "warn", text: "The app isn't running", hint: "It starts by itself when you download a file." },
  "not-installed": { dot: "bad", text: "The app isn't installed", hint: "Install the Download Manager app, then reopen this window." },
  error: { dot: "bad", text: "Can't reach the app" },
};

async function render() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const site = (() => {
    try { return tab?.url && /^https?:/.test(tab.url) ? new URL(tab.url).hostname.replace(/^www\./, "") : null; } catch { return null; }
  })();

  const res = await chrome.runtime.sendMessage({ cmd: "status" });
  const st = STATES[res.state] ?? STATES.error;
  $("dot").className = `dot ${st.dot}`;
  $("status-text").textContent = res.state === "running" && res.appVersion ? `${st.text} (v${res.appVersion})` : st.text;
  const hint = st.hint ?? (res.state === "error" ? res.message : "");
  $("status-hint").hidden = !hint;
  $("status-hint").textContent = hint ?? "";

  const s = res.settings;
  $("enabled").checked = s.enabled;
  $("enabled").onchange = (e) => chrome.runtime.sendMessage({ cmd: "set", values: { enabled: e.target.checked } });

  if (site) {
    $("site-row").hidden = false;
    $("site").textContent = site;
    $("site-off").checked = s.disabledSites.includes(site);
    $("site-off").onchange = async (e) => {
      const { settings } = await chrome.runtime.sendMessage({ cmd: "status" });
      const set = new Set(settings.disabledSites);
      e.target.checked ? set.add(site) : set.delete(site);
      chrome.runtime.sendMessage({ cmd: "set", values: { disabledSites: [...set] } });
    };
  }
}

render();
