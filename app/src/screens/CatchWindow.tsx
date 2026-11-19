// S03: the prompt that appears over the browser when the extension hands over a download.
// Its own always-on-top window. Enter starts, Esc cancels.

import { Globe, Info, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Api } from "../api";
import { bytes, middle } from "../format";
import type { CatchView, Category, ProbeResult } from "../types";
import { Button, Field, inputClass, typeIcon } from "../components/ui";

function categoryFor(name: string, cats: Category[]): Category | undefined {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return cats.find((c) => c.extensions.includes(ext)) ?? cats.find((c) => c.name === "General");
}

const host = (u: string | null) => {
  try { return u ? new URL(u).host : null; } catch { return null; }
};

export function CatchWindow({ api, cid }: { api: Api; cid: number }) {
  const [info, setInfo] = useState<CatchView | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [defaultDir, setDefaultDir] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState<number | undefined>();
  const [busy, setBusy] = useState<"now" | "later" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "New download";
    (async () => {
      try {
        const [c, cs, dir] = await Promise.all([api.getCatch(cid), api.categories(), api.defaultDir()]);
        setInfo(c);
        setCats(cs);
        setDefaultDir(dir);
        const n = c.fileName || c.url.split("/").pop()?.split("?")[0] || "download";
        setName(n);
        setCategoryId(categoryFor(n, cs)?.id);
        try {
          const p = await api.probeCatch(cid);
          setProbe(p);
          // the server's name is more reliable than the browser's guess, unless the browser had one
          if (!c.fileName) {
            setName(p.fileName);
            setCategoryId(categoryFor(p.fileName, cs)?.id);
          }
        } catch (e) {
          setProbeError(String(e));
        }
      } catch (e) {
        setError(String(e));
      }
    })();
  }, [api, cid]);

  const category = cats.find((c) => c.id === categoryId);
  const saveTo = useMemo(() => {
    if (!category) return defaultDir;
    if (category.saveDir) return category.saveDir;
    return category.name === "General" ? defaultDir : `${defaultDir}\\${category.name}`;
  }, [category, defaultDir]);
  const size = probe?.size ?? info?.size ?? null;
  const Icon = typeIcon(category?.name);

  async function go(start: boolean) {
    setBusy(start ? "now" : "later");
    setError(null);
    try {
      await api.acceptCatch(cid, name.trim() || undefined, categoryId, start);
      await api.closeWindow();
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  }
  async function cancel() {
    await api.cancelCatch(cid).catch(() => {});
    await api.closeWindow();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const ready = !!info && !busy && name.trim().length > 0;

  return (
    <form className="flex h-screen flex-col bg-surface-raised text-text" onSubmit={(e) => { e.preventDefault(); if (ready) go(true); }}>
      <div className="flex flex-1 flex-col gap-4 overflow-auto p-6">
        <div className="flex items-start gap-3">
          <Icon className="mt-5 size-8 shrink-0 text-muted" strokeWidth={1.5} aria-hidden />
          <div className="min-w-0 flex-1">
            <Field label="Save as">
              {(id) => <input id={id} data-autofocus autoFocus value={name} onChange={(e) => setName(e.target.value)} className={inputClass + " font-semibold"} />}
            </Field>
          </div>
          <div className="mt-5 w-24 shrink-0 text-right">
            <div className="text-caption text-muted">Size</div>
            <div className="num">{size == null ? (probe || probeError ? "Unknown" : "…") : bytes(size)}</div>
          </div>
        </div>

        <div className="grid grid-cols-[150px_1fr] gap-3">
          <Field label="Category">
            {(id) => (
              <select id={id} value={categoryId ?? ""} onChange={(e) => setCategoryId(Number(e.target.value))} className={inputClass}>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Save to">
            {(id) => <input id={id} value={saveTo} readOnly className={inputClass + " bg-surface font-mono text-caption"} />}
          </Field>
        </div>

        {info && (
          <p className="flex min-w-0 items-center gap-2 text-caption text-muted" title={info.url}>
            <Globe className="size-icon shrink-0" aria-hidden />
            <span className="truncate">{info.source === "clipboard" ? "You copied this link" : `From ${host(info.tabUrl) ?? host(info.url)}`} · {middle(info.url, 70)}</span>
          </p>
        )}
        {probe && (probe.resumable ? (
          <p className="flex items-center gap-2 text-caption text-muted"><Info className="size-icon shrink-0" aria-hidden /> Downloads over several connections and can be paused and resumed.</p>
        ) : (
          <p className="flex items-center gap-2 text-caption text-warning"><TriangleAlert className="size-icon shrink-0" aria-hidden /> This server can't pause and resume. If it's interrupted it starts again.</p>
        ))}
        {probeError && <p className="text-caption text-warning">Couldn't check the file first ({probeError}). You can still try to download it.</p>}
        {error && <p role="alert" className="text-caption text-danger">{error}</p>}
      </div>

      <div className="flex justify-end gap-2 border-t border-border bg-surface px-6 py-4">
        <Button type="button" onClick={cancel}>Cancel</Button>
        <Button type="button" onClick={() => go(false)} disabled={!ready} loading={busy === "later"}>Download later</Button>
        <Button type="submit" variant="primary" disabled={!ready} loading={busy === "now"}>Start download</Button>
      </div>
    </form>
  );
}
