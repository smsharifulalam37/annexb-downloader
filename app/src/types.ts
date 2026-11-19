// Mirrors dm-core's serde types (camelCase on the wire).

export type Status = "queued" | "connecting" | "downloading" | "paused" | "error" | "done";

export interface Download {
  id: number;
  url: string;
  finalUrl: string | null;
  fileName: string;
  saveDir: string;
  tempPath: string | null;
  categoryId: number | null;
  sizeBytes: number | null;
  downloadedBytes: number;
  status: Status;
  resumable: boolean | null;
  maxConnections: number | null;
  etag: string | null;
  lastModified: string | null;
  mimeType: string | null;
  referrer: string | null;
  userAgent: string | null;
  source: string;
  description: string | null;
  errorText: string | null;
  addedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  speedLimitBps: number | null;
}

export interface Segment {
  id: number;
  downloadId: number;
  start: number;
  end: number;
  downloaded: number;
  status: string;
}

export interface SegmentProgress {
  id: number;
  start: number;
  end: number;
  downloaded: number;
}

export interface Category {
  id: number;
  name: string;
  extensions: string[];
  saveDir: string | null;
  isBuiltin: boolean;
}

export interface ProbeResult {
  finalUrl: string;
  fileName: string;
  size: number | null;
  resumable: boolean;
  mime: string | null;
  etag: string | null;
  lastModified: string | null;
}

export interface AddRequest {
  url: string;
  fileName?: string;
  saveDir?: string;
  categoryId?: number;
  start: boolean;
  maxConnections?: number;
  source?: string;
  description?: string;
}

export type EngineEvent =
  | {
      type: "progress";
      id: number;
      downloaded: number;
      size: number | null;
      speedBps: number;
      etaS: number | null;
      connections: number;
      segments: SegmentProgress[];
    }
  | { type: "state"; id: number; status: Status; error: string | null }
  | ({ type: "added" } & Download)
  | { type: "done"; id: number; path: string }
  | { type: "queue"; id: number; running: boolean }
  | { type: "queueFinished"; id: number; name: string; whenDone: string; programPath: string | null };

/** Live numbers that only exist while a download runs. */
export interface Live {
  speedBps: number;
  etaS: number | null;
  connections: number;
  segments: SegmentProgress[];
}

/** A download the browser handed over, as a catch window sees it (no cookies). */
export interface CatchView {
  url: string;
  fileName: string | null;
  size: number | null;
  mime: string | null;
  tabUrl: string | null;
  /** "browser" or "clipboard" */
  source: string;
}

export interface ServerLimit { host: string; max: number }

export interface ProxySettings {
  mode: "system" | "none" | "manual";
  address: string | null;
  username: string | null;
  bypass: string[];
}

export interface Settings {
  maxConnections: number;
  speedLimitKbps: number | null;
  speedLimitOn: boolean;
  serverLimits: ServerLimit[];
  defaultDir: string | null;
  retryCount: number;
  proxy: ProxySettings;
  showCatchPrompt: boolean;
  showDoneDialog: boolean;
  showProgressWindow: boolean;
  clipboardMonitor: boolean;
  startWithWindows: boolean;
  theme: "system" | "light" | "dark";
}

export interface SiteLogin { id: number; urlPattern: string; username: string; credentialKey: string }

export type WhenDone = "nothing" | "exit" | "sleep" | "hibernate" | "shutdown" | "run_program";

export interface Schedule {
  mode: "once" | "periodic";
  startTime: string | null;
  stopTime: string | null;
  runDate: string | null;
  daysOfWeek: number[];
  repeatMinutes: number | null;
  whenDone: WhenDone;
  programPath: string | null;
  keepAwake: boolean;
  lastRunAt?: number | null;
}

export interface Queue {
  id: number;
  name: string;
  kind: "main" | "sync" | "custom";
  filesAtOnce: number;
  maxRetries: number | null;
  retryDelayS: number;
  isRunning: boolean;
  schedule: Schedule | null;
  itemIds: number[];
}

export interface QueuePatch {
  name?: string;
  filesAtOnce?: number;
  maxRetries?: number | null;
  retryDelayS?: number;
}

export interface WhenDoneRequest { queue: string; action: WhenDone; program: string | null }
