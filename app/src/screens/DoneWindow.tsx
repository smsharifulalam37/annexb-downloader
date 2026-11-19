// S05: the small window that appears when a download finishes.

import { CircleCheck, ExternalLink, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { Api } from "../api";
import { bytes } from "../format";
import type { Download } from "../types";
import { Button } from "../components/ui";

export function DoneWindow({ api, id }: { api: Api; id: number }) {
  const [d, setD] = useState<Download | null>(null);
  const [dontShow, setDontShow] = useState(false);

  useEffect(() => {
    document.title = "Download complete";
    api.get(id).then((r) => setD(r.download)).catch(() => api.closeWindow());
  }, [api, id]);

  async function close(after?: () => Promise<void>) {
    if (dontShow) {
      const s = await api.settings();
      await api.saveSettings({ ...s, showDoneDialog: false });
    }
    await after?.().catch(() => {});
    await api.closeWindow();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!d) return null;
  return (
    <div className="flex h-screen flex-col bg-surface-raised text-text">
      <div className="flex flex-1 items-start gap-3 p-6">
        <CircleCheck className="mt-0.5 size-8 shrink-0 text-success" strokeWidth={1.5} aria-hidden />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-subtitle font-semibold" title={d.fileName}>{d.fileName}</h1>
          <p className="num text-muted">Finished · {bytes(d.sizeBytes)}, all of it saved</p>
          <p className="mt-1 truncate font-mono text-caption text-muted" title={d.saveDir}>{d.saveDir}</p>
          <label className="mt-3 flex items-center gap-2 text-caption text-muted">
            <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Don't show this again
          </label>
        </div>
      </div>
      <div data-footer className="flex justify-end gap-2 border-t border-border bg-surface px-6 py-4">
        <Button onClick={() => close()}>Close</Button>
        <Button icon={FolderOpen} onClick={() => close(() => api.openFolder(id))}>Open folder</Button>
        <Button variant="primary" icon={ExternalLink} data-autofocus autoFocus onClick={() => close(() => api.openFile(id))}>Open</Button>
      </div>
    </div>
  );
}
