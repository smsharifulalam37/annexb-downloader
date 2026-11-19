// Smoke test of the real app's settings, logins, Start with Windows and queue commands,
// driven through its webview. Needs the debug build and the UI dev server (npm --prefix app run dev).
//   node scripts/smoke-settings.mjs
// Everything it creates (a Run entry, a Credential Manager entry, a queue) is removed again.
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (c, what, d = "") => { console.log(c ? "  PASS" : "  FAIL", what, d ? `(${d})` : ""); if (!c) ok = false; };
const ps = (cmd) => execSync(`powershell -NoProfile -Command "${cmd}"`).toString().trim();

const app = spawn(`${root}/target/debug/dm-app.exe`, ["--background"], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` }, stdio: "ignore",
});
let ws;
try {
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page"); } catch {}
    if (!target) await sleep(250);
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let n = 0; const waiting = new Map();
  ws.onmessage = (m) => { const x = JSON.parse(m.data); waiting.get(x.id)?.(x); waiting.delete(x.id); };
  const evaluate = (expression) => new Promise((res, rej) => {
    const id = ++n; waiting.set(id, (x) => x.result?.exceptionDetails ? rej(new Error(x.result.exceptionDetails.exception?.description)) : res(x.result?.result?.value));
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  for (let i = 0; i < 40 && !(await evaluate("!!window.__TAURI_INTERNALS__")); i++) await sleep(250);
  const invoke = (cmd, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).catch(e => ({ error: String(e) }))`);

  const original = await invoke("settings_get");
  check(original.maxConnections >= 1, "settings load", `theme ${original.theme}, ${original.maxConnections} connections`);

  // settings round-trip, bad proxy refused
  const s2 = await invoke("settings_set", { settings: { ...original, theme: "dark", speedLimitKbps: 4096, speedLimitOn: true, serverLimits: [{ host: "*.slow.test", max: 2 }] } });
  check(s2.theme === "dark" && s2.speedLimitOn && s2.serverLimits.length === 1, "settings save and come back");
  const bad = await invoke("settings_set", { settings: { ...original, proxy: { mode: "manual", address: null, username: null, bypass: [] } } });
  check(!!bad.error && bad.error.includes("proxy"), "manual proxy without an address is refused", bad.error);
  check((await invoke("settings_get")).theme === "dark", "the refused save changed nothing");

  // start with Windows -> HKCU Run
  await invoke("settings_set", { settings: { ...s2, startWithWindows: true } });
  const run = ps("(Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Run' -Name 'Annexb Downloader' -ErrorAction SilentlyContinue).'Annexb Downloader'");
  check(run.includes("dm-app.exe") && run.includes("--background"), "Start with Windows adds the Run entry", run);
  await invoke("settings_set", { settings: { ...s2, startWithWindows: false } });
  const gone = ps("[bool](Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Run' -Name 'Annexb Downloader' -ErrorAction SilentlyContinue)");
  check(gone === "False", "turning it off removes it");

  // site login -> Windows Credential Manager
  const l = await invoke("site_login_save", { urlPattern: "smoke-test.invalid", username: "smoke", password: "s3cret-smoke" });
  const listed = ps("cmdkey /list:app.dm.desktop/site:smoke-test.invalid");
  check(!l.error && listed.includes("Target:"), "site login password is in Credential Manager");
  check(!JSON.stringify(await invoke("site_logins_list")).includes("s3cret"), "the password never comes back to the UI");
  await invoke("site_login_delete", { id: l.id });
  check(ps("cmdkey /list:app.dm.desktop/site:smoke-test.invalid").includes("NONE"), "deleting the login deletes the password");

  // queues and schedules
  const q = await invoke("queue_create", { name: "Smoke test queue" });
  const qs = await invoke("schedule_set", { queueId: q.id, schedule: { mode: "periodic", startTime: "02:00", stopTime: "07:00", runDate: null, daysOfWeek: [6, 7], repeatMinutes: null, whenDone: "nothing", programPath: null, keepAwake: true } });
  check(qs.schedule?.startTime === "02:00" && qs.schedule.daysOfWeek.length === 2, "queue schedule saves");
  const badTime = await invoke("schedule_set", { queueId: q.id, schedule: { ...qs.schedule, startTime: "2am" } });
  check(!!badTime.error, "a bad time is refused", badTime.error);
  await invoke("queue_delete", { id: q.id });
  check(!(await invoke("queues_list")).some((x) => x.id === q.id), "queue deleted");

  // Add URL's clipboard prefill, read by the app (no extension in the link, so the
  // clipboard watcher doesn't offer it). The clipboard's text is put back afterwards.
  const saved = ps("Get-Clipboard -Raw");
  try {
    ps("Set-Clipboard -Value 'https://example.test/releases/latest'");
    check((await invoke("clipboard_link")) === "https://example.test/releases/latest", "the app reads a copied link for Add URL");
    ps("Set-Clipboard -Value 'not a link, just words'");
    check((await invoke("clipboard_link")) === null, "plain text isn't treated as a link");
  } finally {
    if (saved) ps(`Set-Clipboard -Value '${saved.replace(/'/g, "''").replace(/"/g, '`"')}'`);
  }

  // put settings back
  const back = await invoke("settings_set", { settings: original });
  check(back.theme === original.theme && back.speedLimitOn === original.speedLimitOn, "original settings restored");
} catch (e) {
  console.log("  FAIL", e.message); ok = false;
} finally {
  ws?.close();
  app.kill();
  console.log(ok ? "SMOKE PASSED" : "SMOKE FAILED");
  process.exit(ok ? 0 : 1);
}
