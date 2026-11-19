// S04: one download's progress in its own small window: every segment, speed, time left,
// connections, its own speed limit, Pause/Resume. Closes itself when the file is done.

import { Pause, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Api } from "../api";
import { bytes, eta, percent, speed } from "../format";
import type { Download, Live, SegmentProgress } from "../types";
import { Button, ProgressBar, SegmentBar, StatusLabel } from "../components/ui";
import { CheckRow } from "./OptionsDialog";

const host = (u: string) => { try { return new URL(u).host; } catch { return u; } };

export function ProgressWindow({ api, id }: { api: Api; id: number }) {
  const [d, setD] = useState<Download | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [saved, setSaved] = useState<SegmentProgress[]>([]);
  const [limitOn, setLimitOn] = useState(false);
  const [kbps, setKbps] = useState(512);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let off: (() => void) | undefined;
    api.get(id).then(({ download, segments }) => {
      setD(download);
      setSaved(segments);
      setLimitOn(download.speedLimitBps != null);
      if (download.speedLimitBps) setKbps(Math.round(download.speedLimitBps / 1024));
    }).catch(() => api.closeWindow());
    api.onEvent(async (e) => {
      if (!("id" in e) || e.id !== id) return;
      if (e.type === "progress") {
        setLive({ speedBps: e.speedBps, etaS: e.etaS, connections: e.connections, segments: e.segments });
        setD((x) => x && { ...x, downloadedBytes: e.downloaded, sizeBytes: e.size ?? x.sizeBytes });
      } else if (e.type === "state") {
        setD((x) => x && { ...x, status: e.status, errorText: e.error });
        if (e.status !== "downloading" && e.status !== "connecting") setLive(null);
        if (e.status === "done") await api.closeWindow(); // the Download complete window takes over
      }
    }).then((f) => (off = f));
    return () => off?.();
  }, [api, id]);

  useEffect(() => {
    if (d) document.title = `${d.sizeBytes ? `${Math.floor(percent(d.downloadedBytes, d.sizeBytes) ?? 0)}% ` : ""}${d.fileName}`;
  }, [d]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") api.closeWindow(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [api]);

  if (!d) return null;
  const running = d.status === "downloading" || d.status === "connecting";
  const size = d.sizeBytes ?? 0;
  const pct = percent(d.downloadedBytes, d.sizeBytes);
  const segments = live?.segments.length ? live.segments : saved.length ? saved : size && d.downloadedBytes ? [{ id: 0, start: 0, end: size - 1, downloaded: d.downloadedBytes }] : [];
  const stat = (label: string, value: string) => (
    <div className="min-w-0">
      <div className="text-caption text-muted">{label}</div>
      <div className="num truncate" title={value}>{value}</div>
    </div>
  );

  async function toggle() {
    if (!d) return;
    setBusy(true);
    try {
      if (running) await api.pause([d.id]);
      else await api.start([d.id]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex h-screen flex-col bg-surface-raised text-text">
      <div className="flex flex-1 flex-col gap-3 overflow-hidden p-5">
        <div className="flex items-center gap-3">
          <h1 className="min-w-0 flex-1 truncate text-subtitle font-semibold" title={d.fileName}>{d.fileName}</h1>
          <StatusLabel status={d.status} title={d.errorText ?? undefined} />
        </div>
        <p className="-mt-2 truncate font-mono text-caption text-muted" title={d.url}>{host(d.finalUrl ?? d.url)}</p>
        {size > 0
          ? <SegmentBar size={size} segments={segments} status={d.status} />
          : <ProgressBar value={null} status={d.status} name={`Progress of ${d.fileName}`} />}
        <div className="flex items-baseline justify-between">
          <span className="num text-title font-semibold">{pct == null ? "—" : `${Math.floor(pct)}%`}</span>
          <span className="num text-muted">{bytes(d.downloadedBytes)} of {bytes(d.sizeBytes)}</span>
        </div>
        <div className="grid grid-cols-4 gap-3">
          {stat("Speed", running ? speed(live?.speedBps) : "—")}
          {stat("Time left", running ? eta(live?.etaS) : "—")}
          {stat("Connections", running ? String(live?.connections ?? 0) : "—")}
          {stat("Resume", d.resumable == null ? "Unknown" : d.resumable ? "Supported" : "Not supported")}
        </div>
        {d.status === "error" && d.errorText && <p role="alert" className="text-caption text-danger">{d.errorText}</p>}
        <div className="flex items-center justify-between border-t border-border pt-2">
          <CheckRow label="Limit this download's speed" checked={limitOn}
            onChange={async (v) => { setLimitOn(v); await api.setSpeedLimit(d.id, v ? kbps : null); }} />
          <span className="inline-flex items-center gap-2">
            <input type="number" aria-label="Speed limit for this download" min={16} value={kbps} disabled={!limitOn}
              onChange={(e) => setKbps(Math.max(16, Number(e.target.value) || 16))}
              onBlur={() => limitOn && api.setSpeedLimit(d.id, kbps)}
              className="num h-control w-24 rounded-sm border border-border-input bg-bg px-2 text-right disabled:bg-surface" />
            <span className="text-muted">KB/s</span>
          </span>
        </div>
      </div>
      <div data-footer className="flex justify-end gap-2 border-t border-border bg-surface px-5 py-3">
        <Button icon={X} onClick={() => api.closeWindow()}>Close</Button>
        <Button variant="primary" icon={running ? Pause : Play} loading={busy} onClick={toggle} autoFocus>
          {running ? "Pause" : "Resume"}
        </Button>
      </div>
    </main>
  );
}
