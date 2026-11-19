// The UI talks to the engine only through this file.
// Inside the Tauri app it calls Rust commands. In a plain browser (`npm run dev`, for
// working on screens) it falls back to an in-memory fake with simulated downloads.

import type { AddRequest, CatchView, Category, Download, EngineEvent, ProbeResult, Segment } from "./types";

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
  /** "main", or "catch-<id>" for a catch window. */
  windowLabel(): string;
  closeWindow(): Promise<void>;
  getCatch(cid: number): Promise<CatchView>;
  probeCatch(cid: number): Promise<ProbeResult>;
  acceptCatch(cid: number, fileName: string | undefined, categoryId: number | undefined, start: boolean): Promise<Download>;
  cancelCatch(cid: number): Promise<void>;
  readonly isFake: boolean;
}

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function tauriApi(): Promise<Api> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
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
    description: null, errorText: null, addedAt: now, startedAt: null, finishedAt: null, ...p,
  });
  const list: Download[] = [
    base({ fileName: "ubuntu-24.04.3-desktop-amd64.iso", categoryId: 2, sizeBytes: 5.7 * 1024 * MB, downloadedBytes: 3.5 * 1024 * MB, status: "paused", addedAt: now - 60e3 }),
    base({ fileName: "annual-report-2025.pdf", categoryId: 3, sizeBytes: 18.4 * MB, downloadedBytes: 18.4 * MB, status: "done", addedAt: now - 3600e3, finishedAt: now - 3500e3 }),
    base({ fileName: "a-very-long-file-name-that-keeps-going-for-quite-a-while-to-test-ellipsis-v2.1.0-final.zip", categoryId: 2, sizeBytes: 812 * MB, downloadedBytes: 120 * MB, status: "error", errorText: "the server answered 403", addedAt: now - 7200e3 }),
    base({ fileName: "podcast-episode-212.mp3", categoryId: 4, sizeBytes: null, resumable: false, status: "queued", addedAt: now - 9000e3 }),
    base({ fileName: "setup-x64.msi", categoryId: 6, sizeBytes: 96 * MB, downloadedBytes: 96 * MB, status: "done", addedAt: now - 86400e3, finishedAt: now - 86000e3 }),
  ];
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
    async categories() { return cats; },
    async defaultDir() { return "C:\\Users\\you\\Downloads"; },
    async openFile() {},
    async openFolder() {},
    async onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    async onUiCommand() { return () => {}; },
    // Preview a catch window in the browser with ?window=catch-1
    windowLabel: () => new URLSearchParams(location.search).get("window") ?? "main",
    async closeWindow() { document.body.innerHTML = "<p style=\"padding:24px\">(window closed)</p>"; },
    async getCatch() { return { url: "https://cdn.example.com/releases/tool-setup-x64.exe?sig=abc", fileName: "tool-setup-x64.exe", size: 84 * MB, mime: "application/octet-stream", tabUrl: "https://example.com/download" }; },
    async probeCatch() { await delay(400); return { finalUrl: "https://cdn.example.com/releases/tool-setup-x64.exe", fileName: "tool-setup-x64.exe", size: 84 * MB, resumable: true, mime: null, etag: null, lastModified: null }; },
    async acceptCatch(_cid, fileName, categoryId, start) { return this.add({ url: "https://cdn.example.com/releases/" + (fileName ?? "tool.exe"), fileName, categoryId, start }); },
    async cancelCatch() {},
  };
}

export const apiPromise: Promise<Api> = inTauri ? tauriApi() : Promise.resolve(fakeApi());
