// The design-system check page (replica-design step 4): every primitive in every state,
// in light and dark. Open with #/design.

import { Download, Pause, Play, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, Field, inputClass, ProgressBar, SegmentBar, StatusLabel, ToolbarButton, typeIcon } from "../components/ui";
import type { Status } from "../types";

const statuses: Status[] = ["queued", "connecting", "downloading", "paused", "error", "done"];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-subtitle font-semibold">{title}</h2>
      <div className="rounded-lg border border-border bg-surface-raised p-5">{children}</div>
    </section>
  );
}

const swatches = ["bg", "surface", "surface-raised", "row-hover", "row-selected", "border", "border-input", "text", "text-muted", "accent", "on-accent", "focus", "danger", "success", "warning", "info", "progress-track"];

export function DesignPage() {
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const pick = (t: typeof theme) => {
    setTheme(t);
    if (t === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
  };
  const MB = 1024 * 1024;
  const size = 64 * MB;
  const segs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: i, start: i * 8 * MB, end: (i + 1) * 8 * MB - 1, downloaded: Math.round([8, 6.5, 5, 8, 3, 7.2, 1.5, 4][i] * MB) }));

  return (
    <div className="min-h-screen overflow-auto bg-bg text-text">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-surface px-6 py-3">
        <h1 className="text-title font-semibold">Design system</h1>
        <span className="text-muted">tokens from replica/design</span>
        <div className="ml-auto flex gap-1" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as const).map((t) => (
            <Button key={t} size="sm" variant={theme === t ? "primary" : "secondary"} role="radio" aria-checked={theme === t} onClick={() => pick(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </Button>
          ))}
        </div>
        <a href="#/" className="text-accent underline underline-offset-2">Back to the app</a>
      </header>

      <main className="mx-auto flex max-w-[1040px] flex-col gap-8 p-6">
        <Section title="Colour roles">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {swatches.map((s) => (
              <div key={s} className="flex items-center gap-2">
                <span className="size-8 shrink-0 rounded-md border border-border" style={{ background: `var(--${s})` }} />
                <code className="text-caption">{s}</code>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Type">
          <div className="flex flex-col gap-2">
            <p className="text-display font-semibold">Display 28</p>
            <p className="text-title font-semibold">Title 20</p>
            <p className="text-subtitle font-semibold">Subtitle 16</p>
            <p className="text-body">Body 14: the quick brown fox downloads 5.7 GB at 11.2 MB/s.</p>
            <p className="text-body font-semibold">Body strong 14</p>
            <p className="text-caption text-muted">Caption 12, muted</p>
            <p className="num font-mono text-caption">Mono / tabular: 0123456789 · C:\Users\you\Downloads</p>
          </div>
        </Section>

        <Section title="Buttons">
          <div className="flex flex-col gap-3">
            {(["md", "sm"] as const).map((sz) => (
              <div key={sz} className="flex flex-wrap items-center gap-2">
                <Button size={sz} variant="primary" icon={Play}>Start download</Button>
                <Button size={sz} variant="secondary">Download later</Button>
                <Button size={sz} variant="subtle" icon={Pause}>Pause</Button>
                <Button size={sz} variant="danger" icon={Trash2}>Delete</Button>
                <Button size={sz} variant="primary" loading>Saving</Button>
                <Button size={sz} disabled>Disabled</Button>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Toolbar buttons">
          <div role="toolbar" className="flex items-center gap-1 rounded-md bg-surface p-1">
            <ToolbarButton icon={Plus} label="Add URL" shortcut="Ctrl+N" />
            <ToolbarButton icon={Play} label="Resume" />
            <ToolbarButton icon={Pause} label="Pause all" pressed />
            <ToolbarButton icon={Trash2} label="Delete" disabled />
          </div>
        </Section>

        <Section title="Status and progress">
          <div className="flex flex-col gap-3">
            {statuses.map((s, i) => (
              <div key={s} className="grid grid-cols-[140px_1fr_48px] items-center gap-4">
                <StatusLabel status={s} />
                <ProgressBar value={s === "done" ? 100 : s === "queued" ? 0 : [0, 0, 62, 41, 18, 100][i]} status={s} />
                <span className="num text-right text-caption text-muted">{[0, 0, 62, 41, 18, 100][i]}%</span>
              </div>
            ))}
            <div className="grid grid-cols-[140px_1fr_48px] items-center gap-4">
              <span className="text-muted">Size unknown</span>
              <ProgressBar value={null} status="downloading" />
              <span />
            </div>
            <div className="mt-2 flex flex-col gap-2">
              <span className="text-caption text-muted">Segmented (S04): 8 connections, each block is one byte range</span>
              <SegmentBar size={size} segments={segs} status="downloading" />
              <SegmentBar size={size} segments={segs} status="paused" />
            </div>
          </div>
        </Section>

        <Section title="Inputs">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Link" hint="Paste a link to a file">{(id, d) => <input id={id} aria-describedby={d} className={inputClass} placeholder="https://example.com/file.zip" />}</Field>
            <Field label="Save to" error="No permission to write here">{(id, d) => <input id={id} aria-describedby={d} aria-invalid className={inputClass + " font-mono text-caption"} defaultValue="C:\Windows\System32" />}</Field>
            <Field label="Disabled">{(id) => <input id={id} disabled className={inputClass} defaultValue="Can't change" />}</Field>
            <Field label="Category">{(id) => <select id={id} className={inputClass}><option>Compressed</option><option>Video</option></select>}</Field>
            <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" defaultChecked className="size-4 accent-[var(--accent)]" /> Show the download complete dialog</label>
          </div>
        </Section>

        <Section title="List rows">
          <div className="overflow-hidden rounded-md border border-border">
            {(["Compressed", "Video", "Documents", "Programs"] as const).map((c, i) => {
              const Icon = typeIcon(c);
              const st: Status = (["downloading", "paused", "error", "done"] as const)[i];
              return (
                <div key={c} className={"grid h-row grid-cols-[1fr_88px_150px_120px] items-center gap-3 px-4 " + (i === 1 ? "bg-row-selected" : i === 0 ? "bg-row-hover" : "bg-bg")}>
                  <span className="flex items-center gap-2"><Icon className="size-icon text-muted" aria-hidden />{["ubuntu-24.04.iso", "lecture-07.mp4", "report.pdf", "setup.msi"][i]}</span>
                  <span className="num text-right text-muted">{["5.7 GB", "812 MB", "18.4 MB", "96.0 MB"][i]}</span>
                  <ProgressBar value={[62, 41, 18, 100][i]} status={st} />
                  <StatusLabel status={st} />
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-caption text-muted">Row 1 hover, row 2 selected. Error text and status colours pass AA on selected rows.</p>
        </Section>

        <Section title="Dialog surface">
          <div className="w-dialog-md max-w-full rounded-lg border border-border bg-surface-raised shadow-dialog">
            <div className="px-6 pt-5 pb-2 text-subtitle font-semibold">Add a download</div>
            <div className="px-6 pb-5 text-muted">Body text sits on surface-raised, with 24 px padding.</div>
            <div className="flex justify-end gap-2 rounded-b-lg border-t border-border bg-surface px-6 py-4">
              <Button>Cancel</Button><Button variant="primary" icon={Download}>Start download</Button>
            </div>
          </div>
        </Section>
      </main>
    </div>
  );
}
