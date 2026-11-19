// The UI talks to the engine only through this file.
// Inside the Tauri app it calls Rust commands. In a plain browser (`npm run dev`, for
// working on screens) it falls back to an in-memory fake with simulated downloads.

import type {
  AddRequest, CatchView, Category, Download, EngineEvent, ProbeResult, Queue, QueuePatch, Schedule, Segment, Settings, SiteLogin,
  WhenDoneRequest,
} from "./types";

export interface Api {
  probe(url: string): Promise<ProbeResult>;
  add(req: AddRequest): Promise<Download>;
  start(ids: number[]): Promise<void>;
  pause(ids: number[]): Promise<void>;
  stopAll(): Promise<void>;
  remove(ids: number[], deleteFiles: boolean): Promise<void>;
  list(): Promise<Download[]>;
  get(id: number): Promise<{ download: Download; segments: Segment[] }>;
  categories(): Promise<Category[]>;
  defaultDir(): Promise<string>;
  openFile(id: number): Promise<void>;
  openFolder(id: number): Promise<void>;
  onEvent(cb: (e: EngineEvent) => void): Promise<() => void>;
  /** Commands from the tray menu, e.g. "add-url". */
  onUiCommand(cb: (cmd: string) => void): Promise<() => void>;
  /** "main", "catch-<id>" for a catch window, "done-<id>" for a download-complete window. */
  windowLabel(): string;
  closeWindow(): Promise<void>;
  getCatch(cid: number): Promise<CatchView>;
  probeCatch(cid: number): Promise<ProbeResult>;
  acceptCatch(cid: number, fileName: string | undefined, categoryId: number | undefined, start: boolean): Promise<Download>;
  cancelCatch(cid: number): Promise<void>;
  // milestone 3
  refreshUrl(id: number, url: string): Promise<Download>;
  setSpeedLimit(id: number, kbps: number | null): Promise<void>;
  updateCategory(id: number, saveDir: string | null, extensions: string[]): Promise<Category[]>;
  settings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<Settings>;
  setProxyPassword(password: string | null): Promise<void>;
  siteLogins(): Promise<SiteLogin[]>;
  saveSiteLogin(urlPattern: string, username: string, password: string | null): Promise<SiteLogin>;
  deleteSiteLogin(id: number): Promise<void>;
  queues(): Promise<Queue[]>;
  createQueue(name: string): Promise<Queue>;
  updateQueue(id: number, patch: QueuePatch): Promise<Queue>;
  deleteQueue(id: number): Promise<void>;
  queueAdd(queueId: number, ids: number[]): Promise<void>;
  queueRemove(ids: number[]): Promise<void>;
  queueReorder(queueId: number, ids: number[]): Promise<void>;
  startQueue(id: number): Promise<void>;
  stopQueue(id: number): Promise<void>;
  setSchedule(queueId: number, s: Schedule | null): Promise<Queue>;
  whenDoneRun(action: string, program: string | null): Promise<void>;
  pickFolder(start?: string): Promise<string | null>;
  /** The link on the clipboard, if it holds exactly one. */
  clipboardLink(): Promise<string | null>;
  /** Open (or bring forward) a download's progress window (S04). */
  showProgress(id: number): Promise<void>;
  pickProgram(): Promise<string | null>;
  onSettings(cb: (s: Settings) => void): Promise<() => void>;
  onWhenDone(cb: (r: WhenDoneRequest) => void): Promise<() => void>;
  readonly isFake: boolean;
}

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function tauriApi(): Promise<Api> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  const pick = async (opts: Record<string, unknown>) => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open(opts);
    return typeof r === "string" ? r : null;
  };
  return {
    isFake: false,
    probe: (url) => invoke("probe_url", { url }),
    add: (req) => invoke("add_download", { req }),
    start: (ids) => invoke("start_downloads", { ids }),
    pause: (ids) => invoke("pause_downloads", { ids }),
    stopAll: () => invoke("stop_all"),
    remove: (ids, deleteFiles) => invoke("delete_downloads", { ids, deleteFiles }),
    list: () => invoke("list_downloads"),
    get: (id) => invoke("get_download", { id }),
    categories: () => invoke("categories_list"),
    defaultDir: () => invoke("default_dir"),
    openFile: (id) => invoke("open_file", { id }),
    openFolder: (id) => invoke("open_folder", { id }),
    onEvent: async (cb) => listen<EngineEvent>("dm-event", (e) => cb(e.payload)),
    onUiCommand: async (cb) => listen<string>("ui-command", (e) => cb(e.payload)),
    windowLabel: () => win.label,
    closeWindow: () => win.close(),
    getCatch: (cid) => invoke("get_catch", { cid }),
    probeCatch: (cid) => invoke("probe_catch", { cid }),
    acceptCatch: (cid, fileName, categoryId, start) => invoke("accept_catch", { cid, fileName, categoryId, start }),
    cancelCatch: (cid) => invoke("cancel_catch", { cid }),
    refreshUrl: (id, url) => invoke("refresh_url", { id, url }),
    setSpeedLimit: (id, kbps) => invoke("set_speed_limit", { id, kbps }),
    updateCategory: (id, saveDir, extensions) => invoke("category_update", { id, saveDir, extensions }),
    settings: () => invoke("settings_get"),
    saveSettings: (settings) => invoke("settings_set", { settings }),
    setProxyPassword: (password) => invoke("set_proxy_password", { password }),
    siteLogins: () => invoke("site_logins_list"),
    saveSiteLogin: (urlPattern, username, password) => invoke("site_login_save", { urlPattern, username, password }),
    deleteSiteLogin: (id) => invoke("site_login_delete", { id }),
    queues: () => invoke("queues_list"),
    createQueue: (name) => invoke("queue_create", { name }),
    updateQueue: (id, patch) => invoke("queue_update", { id, patch }),
    deleteQueue: (id) => invoke("queue_delete", { id }),
    queueAdd: (queueId, ids) => invoke("queue_add", { queueId, ids }),
    queueRemove: (ids) => invoke("queue_remove", { ids }),
    queueReorder: (queueId, ids) => invoke("queue_reorder", { queueId, ids }),
    startQueue: (id) => invoke("queue_start", { id }),
    stopQueue: (id) => invoke("queue_stop", { id }),
    setSchedule: (queueId, schedule) => invoke("schedule_set", { queueId, schedule }),
    whenDoneRun: (action, program) => invoke("when_done_run", { action, program }),
    clipboardLink: () => invoke("clipboard_link"),
    showProgress: (id) => invoke("show_progress", { id }),
    pickFolder: (start) => pick({ directory: true, defaultPath: start || undefined }),
    pickProgram: () => pick({ filters: [{ name: "Programs", extensions: ["exe", "bat", "cmd"] }] }),
    onSettings: async (cb) => listen<Settings>("settings-changed", (e) => cb(e.payload)),
    onWhenDone: async (cb) => listen<WhenDoneRequest>("when-done", (e) => cb(e.payload)),
  };
}

// ---------------------------------------------------------------- browser fake

function fakeApi(): Api {
  const MB = 1024 * 1024;
  const cats: Category[] = ["General", "Compressed", "Documents", "Music", "Video", "Programs", "Images"].map(
    (name, i) => ({ id: i + 1, name, extensions: [], saveDir: null, isBuiltin: true }),
  );
  const extCat: Record<string, number> = { zip: 2, iso: 2, pdf: 3, mp3: 4, mp4: 5, mkv: 5, exe: 6, msi: 6, png: 7 };
  for (const [ext, id] of Object.entries(extCat)) cats[id - 1].extensions.push(ext);
  const listeners = new Set<(e: EngineEvent) => void>();
  const emit = (e: EngineEvent) => listeners.forEach((l) => l(e));
  const segs = new Map<number, Segment[]>();
  const timers = new Map<number, number>();
  let nextId = 1;
  const now = Date.now();
  const base = (p: Partial<Download>): Download => ({
    id: nextId++, url: "https://example.com/file", finalUrl: null, fileName: "file.bin", saveDir: "C:\\Users\\you\\Downloads",
    tempPath: null, categoryId: 1, sizeBytes: 100 * MB, downloadedBytes: 0, status: "queued", resumable: true,
    maxConnections: null, etag: null, lastModified: null, mimeType: null, referrer: null, userAgent: null, source: "manual",
    description: null, errorText: null, addedAt: now, startedAt: null, finishedAt: null, speedLimitBps: null, ...p,
  });
  const list: Download[] = [
    base({ fileName: "ubuntu-24.04.3-desktop-amd64.iso", categoryId: 2, sizeBytes: 5.7 * 1024 * MB, downloadedBytes: 3.5 * 1024 * MB, status: "paused", addedAt: now - 60e3 }),
    base({ fileName: "annual-report-2025.pdf", categoryId: 3, sizeBytes: 18.4 * MB, downloadedBytes: 18.4 * MB, status: "done", addedAt: now - 3600e3, finishedAt: now - 3500e3 }),
    base({ fileName: "a-very-long-file-name-that-keeps-going-for-quite-a-while-to-test-ellipsis-v2.1.0-final.zip", categoryId: 2, sizeBytes: 812 * MB, downloadedBytes: 120 * MB, status: "error", errorText: "the server answered 403", addedAt: now - 7200e3 }),
    base({ fileName: "podcast-episode-212.mp3", categoryId: 4, sizeBytes: null, resumable: false, status: "queued", addedAt: now - 9000e3 }),
    base({ fileName: "setup-x64.msi", categoryId: 6, sizeBytes: 96 * MB, downloadedBytes: 96 * MB, status: "done", addedAt: now - 86400e3, finishedAt: now - 86000e3 }),
  ];
  // ?many=10000 adds that many finished downloads, to try the list at scale
  const many = Number(new URLSearchParams(location.search).get("many") || 0);
  for (let i = 0; i < many; i++) list.push(base({ fileName: `bulk-file-${String(i).padStart(5, "0")}.zip`, categoryId: 2, sizeBytes: (i % 900 + 1) * MB, downloadedBytes: (i % 900 + 1) * MB, status: "done", addedAt: now - 1e8 - i * 1000 }));
  const find = (id: number) => list.find((d) => d.id === id)!;

  const run = (id: number) => {
    const d = find(id);
    if (timers.has(id) || d.status === "done") return;
    const size = d.sizeBytes ?? 200 * MB;
    if (!segs.has(id)) {
      const n = d.resumable ? 8 : 1;
      const chunk = Math.floor(size / n);
      segs.set(id, Array.from({ length: n }, (_, i) => ({
        id: id * 100 + i, downloadId: id, start: i * chunk, end: i === n - 1 ? size - 1 : (i + 1) * chunk - 1,
        downloaded: Math.min(Math.floor(d.downloadedBytes / n), chunk), status: "pending",
      })));
    }
    d.status = "downloading";
    emit({ type: "state", id, status: "downloading", error: null });
    const t = window.setInterval(() => {
      const ss = segs.get(id)!;
      for (const s of ss) {
        const len = s.end - s.start + 1;
        s.downloaded = Math.min(len, s.downloaded + Math.floor(MB * (0.8 + Math.random() * 2.4)));
      }
      d.downloadedBytes = ss.reduce((a, s) => a + s.downloaded, 0);
      const active = ss.filter((s) => s.downloaded < s.end - s.start + 1).length;
      const speed = active * 1.6 * MB * 4;
      emit({ type: "progress", id, downloaded: d.downloadedBytes, size, speedBps: speed, etaS: speed ? Math.round((size - d.downloadedBytes) / speed) : null, connections: active, segments: ss.map(({ id, start, end, downloaded }) => ({ id, start, end, downloaded })) });
      if (d.downloadedBytes >= size) {
        window.clearInterval(t);
        timers.delete(id);
        d.status = "done";
        d.sizeBytes = size;
        d.finishedAt = Date.now();
        emit({ type: "done", id, path: `${d.saveDir}\\${d.fileName}` });
        emit({ type: "state", id, status: "done", error: null });
      }
    }, 250);
    timers.set(id, t);
  };
  const stop = (id: number) => {
    const t = timers.get(id);
    if (t !== undefined) window.clearInterval(t);
    timers.delete(id);
    const d = find(id);
    if (d.status !== "done") {
      d.status = "paused";
      emit({ type: "state", id, status: "paused", error: null });
    }
  };
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // settings, queues, logins: in memory, no real effects
  let settings: Settings = {
    maxConnections: 8, speedLimitKbps: null, speedLimitOn: false, serverLimits: [], defaultDir: null, retryCount: 3,
    proxy: { mode: "system", address: null, username: null, bypass: ["localhost", "127.0.0.1"] },
    showCatchPrompt: true, showDoneDialog: true, showProgressWindow: false, clipboardMonitor: true, startWithWindows: false, theme: "system",
  };
  const settingsListeners = new Set<(s: Settings) => void>();
  let logins: SiteLogin[] = [{ id: 1, urlPattern: "files.example.com", username: "me", credentialKey: "site:files.example.com" }];
  let nextQ = 3;
  let queues: Queue[] = [
    { id: 1, name: "Main", kind: "main", filesAtOnce: 1, maxRetries: null, retryDelayS: 30, isRunning: false, schedule: null, itemIds: [list[0].id, list[3].id] },
    { id: 2, name: "Sync", kind: "sync", filesAtOnce: 1, maxRetries: null, retryDelayS: 30, isRunning: false, schedule: null, itemIds: [] },
  ];
  const q = (id: number) => queues.find((x) => x.id === id)!;
  const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

  return {
    isFake: true,
    async probe(url) {
      await delay(500);
      if (!/^https?:\/\//i.test(url)) throw "not a valid link";
      const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "download");
      return { finalUrl: url, fileName: name, size: Math.round((20 + Math.random() * 900) * MB), resumable: !name.endsWith(".mp3"), mime: null, etag: null, lastModified: null };
    },
    async add(req) {
      const p = await this.probe(req.url);
      const fileName = req.fileName || p.fileName;
      const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
      const d = base({ url: req.url, fileName, sizeBytes: p.size, resumable: p.resumable, categoryId: req.categoryId ?? extCat[ext] ?? 1, addedAt: Date.now() });
      list.unshift(d);
      emit({ type: "added", ...d });
      if (req.start) run(d.id);
      return d;
    },
    async start(ids) { ids.forEach(run); },
    async pause(ids) { ids.forEach(stop); },
    async stopAll() { [...timers.keys()].forEach(stop); },
    async remove(ids) {
      ids.forEach(stop);
      for (const id of ids) list.splice(list.findIndex((d) => d.id === id), 1);
    },
    async list() { return list.map((d) => ({ ...d })); },
    async get(id) { return { download: { ...find(id) }, segments: segs.get(id) ?? [] }; },
    async categories() { return copy(cats); },
    async defaultDir() { return settings.defaultDir ?? "C:\\Users\\you\\Downloads"; },
    async openFile() {},
    async openFolder() {},
    async onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    async onUiCommand() { return () => {}; },
    // Preview pop-ups in the browser with ?window=catch-1, ?window=done-2 or ?window=progress-1
    windowLabel: () => new URLSearchParams(location.search).get("window") ?? "main",
    async closeWindow() { document.body.innerHTML = "<p style=\"padding:24px\">(window closed)</p>"; },
    async getCatch() { return { url: "https://cdn.example.com/releases/tool-setup-x64.exe?sig=abc", fileName: "tool-setup-x64.exe", size: 84 * MB, mime: "application/octet-stream", tabUrl: "https://example.com/download", source: new URLSearchParams(location.search).get("source") ?? "browser" }; },
    async probeCatch() { await delay(400); return { finalUrl: "https://cdn.example.com/releases/tool-setup-x64.exe", fileName: "tool-setup-x64.exe", size: 84 * MB, resumable: true, mime: null, etag: null, lastModified: null }; },
    async acceptCatch(_cid, fileName, categoryId, start) { return this.add({ url: "https://cdn.example.com/releases/" + (fileName ?? "tool.exe"), fileName, categoryId, start }); },
    async cancelCatch() {},
    async refreshUrl(id, url) {
      if (!/^https?:\/\//i.test(url)) throw "not a valid link";
      await delay(300);
      find(id).url = url;
      return { ...find(id) };
    },
    async setSpeedLimit(id, kbps) { find(id).speedLimitBps = kbps ? kbps * 1024 : null; },
    async updateCategory(id, saveDir, extensions) {
      const c = cats.find((x) => x.id === id)!;
      c.saveDir = saveDir;
      c.extensions = extensions;
      return copy(cats);
    },
    async settings() { return copy(settings); },
    async saveSettings(s) {
      if (s.proxy.mode === "manual" && !s.proxy.address) throw "enter the proxy address";
      settings = copy(s);
      settingsListeners.forEach((l) => l(copy(settings)));
      return copy(settings);
    },
    async setProxyPassword() {},
    async siteLogins() { return copy(logins); },
    async saveSiteLogin(urlPattern, username) {
      if (!urlPattern.trim() || !username.trim()) throw "enter a site and a user name";
      const existing = logins.find((l) => l.urlPattern === urlPattern);
      if (existing) { existing.username = username; return copy(existing); }
      const l = { id: Date.now(), urlPattern, username, credentialKey: `site:${urlPattern}` };
      logins.push(l);
      return copy(l);
    },
    async deleteSiteLogin(id) { logins = logins.filter((l) => l.id !== id); },
    async queues() { return copy(queues); },
    async createQueue(name) {
      if (!name.trim()) throw "give the queue a name";
      if (queues.some((x) => x.name === name.trim())) throw `there's already a queue called "${name.trim()}"`;
      const nq: Queue = { id: nextQ++, name: name.trim(), kind: "custom", filesAtOnce: 1, maxRetries: null, retryDelayS: 30, isRunning: false, schedule: null, itemIds: [] };
      queues.push(nq);
      return copy(nq);
    },
    async updateQueue(id, p) { Object.assign(q(id), p); return copy(q(id)); },
    async deleteQueue(id) { queues = queues.filter((x) => x.id !== id || x.kind !== "custom"); },
    async queueAdd(queueId, ids) {
      for (const x of queues) x.itemIds = x.itemIds.filter((i) => !ids.includes(i));
      q(queueId).itemIds.push(...ids);
    },
    async queueRemove(ids) { for (const x of queues) x.itemIds = x.itemIds.filter((i) => !ids.includes(i)); },
    async queueReorder(queueId, ids) {
      const cur = q(queueId).itemIds;
      q(queueId).itemIds = [...ids.filter((i) => cur.includes(i)), ...cur.filter((i) => !ids.includes(i))];
    },
    async startQueue(id) { q(id).isRunning = true; emit({ type: "queue", id, running: true }); },
    async stopQueue(id) { q(id).isRunning = false; emit({ type: "queue", id, running: false }); },
    async setSchedule(queueId, s) {
      for (const t of [s?.startTime, s?.stopTime]) if (t && !/^\d{2}:\d{2}$/.test(t)) throw `"${t}" isn't a time like 02:00`;
      q(queueId).schedule = s ? copy(s) : null;
      return copy(q(queueId));
    },
    async whenDoneRun() {},
    async showProgress() {},
    async clipboardLink() {
      const t = (await navigator.clipboard?.readText?.().catch(() => "")) ?? "";
      return /^https?:\/\/\S+$/i.test(t.trim()) ? t.trim() : null;
    },
    async pickFolder() { return "C:\\Users\\you\\Downloads\\Picked"; },
    async pickProgram() { return "C:\\Tools\\after-downloads.bat"; },
    async onSettings(cb) { settingsListeners.add(cb); return () => settingsListeners.delete(cb); },
    // preview only: window.__dmFakeWhenDone({ queue, action, program }) shows the countdown
    async onWhenDone(cb) {
      (window as unknown as { __dmFakeWhenDone?: typeof cb }).__dmFakeWhenDone = cb;
      return () => {};
    },
  };
}

export const apiPromise: Promise<Api> = inTauri ? tauriApi() : Promise.resolve(fakeApi());
