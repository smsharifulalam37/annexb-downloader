// S06 Properties: details of one download, refresh an expired link, per-file speed limit.

import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { Api } from "../api";
import { bytes, when } from "../format";
import type { Download } from "../types";
import { Button, Dialog, Field, inputClass, StatusLabel } from "../components/ui";
import { CheckRow } from "./OptionsDialog";

export function PropertiesDialog({ api, d, onClose }: { api: Api; d: Download; onClose: () => void }) {
  const [url, setUrl] = useState(d.url);
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [limitOn, setLimitOn] = useState(d.speedLimitBps != null);
  const [kbps, setKbps] = useState(d.speedLimitBps ? Math.round(d.speedLimitBps / 1024) : 512);

  // the list may hold an older copy: read the current limit
  useEffect(() => {
    api.get(d.id).then(({ download }) => {
      setLimitOn(download.speedLimitBps != null);
      if (download.speedLimitBps) setKbps(Math.round(download.speedLimitBps / 1024));
    }).catch(() => {});
  }, [api, d.id]);

  async function refresh() {
    setRefreshing(true);
    setMsg(null);
    try {
      await api.refreshUrl(d.id, url.trim());
      setMsg({ ok: true, text: "Link updated. Progress kept; resume it to carry on from the new link." });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
    setRefreshing(false);
  }

  const row = (label: string, value: string) => (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-1">
      <span className="text-muted">{label}</span>
      <span className="num min-w-0 break-all" data-selectable>{value}</span>
    </div>
  );

  return (
    <Dialog title="Properties" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { await api.setSpeedLimit(d.id, limitOn ? kbps : null); onClose(); }}>OK</Button>
    </>}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <h3 className="min-w-0 flex-1 truncate font-semibold" title={d.fileName}>{d.fileName}</h3>
          <StatusLabel status={d.status} />
        </div>
        <div>
          {row("Size", d.sizeBytes == null ? "Unknown" : `${bytes(d.sizeBytes)} (${Math.round(d.sizeBytes).toLocaleString()} bytes)`)}
          {row("Downloaded", bytes(d.downloadedBytes))}
          {row("Saved in", d.saveDir)}
          {row("Added", `${when(d.addedAt)} · from ${d.source}`)}
          {row("Resume", d.resumable == null ? "Unknown" : d.resumable ? "Supported" : "Not supported")}
        </div>
        {d.status !== "done" && (
          <Field label="Link" hint="If the link expired, paste a fresh one for the same file. Progress is kept." error={msg && !msg.ok ? msg.text : null}>
            {(id, desc) => (
              <div className="flex gap-2">
                <input id={id} aria-describedby={desc} value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} className={inputClass + " font-mono text-caption"} />
                <Button icon={RefreshCw} loading={refreshing} disabled={url.trim() === d.url} onClick={refresh}>Refresh link</Button>
              </div>
            )}
          </Field>
        )}
        {msg?.ok && <p role="status" className="text-caption text-success">{msg.text}</p>}
        {d.status !== "done" && (
          <div className="flex items-center justify-between">
            <CheckRow label="Limit this download's speed" checked={limitOn} onChange={setLimitOn} />
            <span className="inline-flex items-center gap-2">
              <input type="number" aria-label="Speed limit for this download" min={16} value={kbps} disabled={!limitOn} onChange={(e) => setKbps(Math.max(16, Number(e.target.value) || 16))} className={inputClass + " num w-24 text-right"} />
              <span className="text-muted">KB/s</span>
            </span>
          </div>
        )}
      </div>
    </Dialog>
  );
}
