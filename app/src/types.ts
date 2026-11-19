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
  | { type: "done"; id: number; path: string };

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
}
