// S02 Add URL + S03 catch prompt, combined for the first milestone:
// paste a link, it is probed as you type, then Start now or Download later.

import { Info, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Api } from "../api";
import { bytes } from "../format";
import type { Category, ProbeResult } from "../types";
import { Button, Dialog, Field, inputClass, typeIcon } from "../components/ui";

const looksLikeUrl = (s: string) => /^(https?|ftp):\/\/\S+\.\S+/i.test(s.trim());

function categoryFor(name: string, cats: Category[]): Category | undefined {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return cats.find((c) => c.extensions.includes(ext)) ?? cats.find((c) => c.name === "General");
}

export function AddUrlDialog({ api, categories, defaultDir, onClose }: { api: Api; categories: Category[]; defaultDir: string; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState<number | undefined>();
  const [saving, setSaving] = useState<"now" | "later" | null>(null);

  // Prefill from the clipboard if it holds a link (the browser may refuse; that's fine).
  useEffect(() => {
    navigator.clipboard?.readText?.().then((t) => looksLikeUrl(t) && setUrl((u) => u || t.trim())).catch(() => {});
  }, []);

  // Probe 400 ms after typing stops.
  useEffect(() => {
    setProbe(null);
    setError(null);
    if (!looksLikeUrl(url)) return;
    let stale = false;
    const t = setTimeout(async () => {
      setProbing(true);
      try {
        const p = await api.probe(url.trim());
        if (stale) return;
        setProbe(p);
        setName(p.fileName);
        setCategoryId(categoryFor(p.fileName, categories)?.id);
      } catch (e) {
        if (!stale) setError(String(e));
      } finally {
        if (!stale) setProbing(false);
      }
    }, 400);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [url, api, categories]);

  const category = categories.find((c) => c.id === categoryId);
  const saveTo = useMemo(() => {
    if (!category) return defaultDir;
    if (category.saveDir) return category.saveDir;
    return category.name === "General" ? defaultDir : `${defaultDir}\\${category.name}`;
  }, [category, defaultDir]);
  const Icon = typeIcon(category?.name);

  async function submit(start: boolean) {
    setSaving(start ? "now" : "later");
    setError(null);
    try {
      await api.add({ url: url.trim(), fileName: name.trim() || undefined, categoryId, start });
      onClose();
    } catch (e) {
      setError(String(e));
      setSaving(null);
    }
  }

  const ready = !!probe && !probing && !saving && name.trim().length > 0;

  return (
    <Dialog
      title="Add a download"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button onClick={() => submit(false)} disabled={!ready} loading={saving === "later"}>Download later</Button>
          <Button variant="primary" onClick={() => submit(true)} disabled={!ready} loading={saving === "now"}>Start download</Button>
        </>
      }
    >
      <form className="flex flex-col gap-4"
        onSubmit={(e) => { e.preventDefault(); if (ready) submit(true); }}
        // Enter starts the download. The buttons sit in the dialog footer, outside this form, so the
        // browser won't submit on Enter by itself when there's more than one field.
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
            e.preventDefault();
            if (ready) submit(true);
          }
        }}>
        <Field label="Link" error={error} hint={!url ? "Paste a link to a file, starting with https://" : undefined}>
          {(id, d) => (
            <input id={id} aria-describedby={d} aria-invalid={!!error} data-autofocus value={url} spellCheck={false}
              onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/file.zip"
              className={inputClass + " font-mono text-caption"} />
          )}
        </Field>

        {probing && <p className="text-caption text-muted" role="status">Checking the link…</p>}

        {probe && (
          <div className="flex flex-col gap-4 rounded-md border border-border bg-bg p-4">
            <div className="flex items-center gap-3">
              <Icon className="size-8 shrink-0 text-muted" strokeWidth={1.5} aria-hidden />
              <div className="min-w-0 flex-1">
                <Field label="Save as">
                  {(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} className={inputClass + " font-semibold"} />}
                </Field>
              </div>
              <div className="w-24 shrink-0 text-right">
                <div className="text-caption text-muted">Size</div>
                <div className="num">{probe.size == null ? "Unknown" : bytes(probe.size)}</div>
              </div>
            </div>
            <div className="grid grid-cols-[160px_1fr] gap-3">
              <Field label="Category">
                {(id) => (
                  <select id={id} value={categoryId ?? ""} onChange={(e) => setCategoryId(Number(e.target.value))} className={inputClass}>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
              </Field>
              <Field label="Save to">
                {(id) => <input id={id} value={saveTo} readOnly className={inputClass + " font-mono text-caption bg-surface"} />}
              </Field>
            </div>
            {probe.resumable ? (
              <p className="flex items-center gap-2 text-caption text-muted">
                <Info className="size-icon shrink-0" aria-hidden /> Downloads over several connections and can be paused and resumed.
              </p>
            ) : (
              <p className="flex items-center gap-2 text-caption text-warning">
                <TriangleAlert className="size-icon shrink-0" aria-hidden /> This server can't pause and resume. If it's interrupted it starts again from the beginning.
              </p>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
