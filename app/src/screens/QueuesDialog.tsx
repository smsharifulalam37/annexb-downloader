// S08 Queues and scheduler: queue list on the left; for the selected queue, its schedule
// and its files (in order).

import { ArrowDown, ArrowUp, CalendarClock, FolderOpen, ListOrdered, Play, Plus, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Api } from "../api";
import { bytes, middle } from "../format";
import type { Download, Queue, Schedule, WhenDone } from "../types";
import { Button, Dialog, Field, inputClass, StatusLabel } from "../components/ui";
import { CheckRow } from "./OptionsDialog";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WHEN_DONE: [WhenDone, string][] = [
  ["nothing", "Do nothing"], ["exit", "Close this app"], ["sleep", "Put the PC to sleep"],
  ["hibernate", "Hibernate the PC"], ["shutdown", "Shut down the PC"], ["run_program", "Run a program"],
];
const AFTER: Record<WhenDone, string> = {
  nothing: "", exit: "close this app", sleep: "put the PC to sleep", hibernate: "hibernate the PC",
  shutdown: "shut down the PC", run_program: "run a program",
};
const emptySchedule = (): Schedule => ({
  mode: "periodic", startTime: "02:00", stopTime: "07:00", runDate: null, daysOfWeek: [], repeatMinutes: null,
  whenDone: "nothing", programPath: null, keepAwake: true,
});

/** "Every day from 02:00 to 07:00", "Sat and Sun at 09:00, then shut down" */
export function describe(s: Schedule | null): string {
  if (!s || !s.startTime) return "Not scheduled";
  const days = s.mode === "once"
    ? (s.runDate ? `On ${s.runDate}` : "Once")
    : s.daysOfWeek.length === 0 || s.daysOfWeek.length === 7 ? "Every day" : s.daysOfWeek.slice().sort().map((d) => DAYS[d - 1]).join(", ");
  const time = s.stopTime ? `from ${s.startTime} to ${s.stopTime}` : `at ${s.startTime}`;
  const done = s.whenDone !== "nothing" ? `, then ${AFTER[s.whenDone]}` : "";
  return `${days} ${time}${done}`;
}

export function QueuesDialog({ api, downloads, initial, onClose }: { api: Api; downloads: Download[]; initial?: number; onClose: () => void }) {
  const [queues, setQueues] = useState<Queue[]>([]);
  const [sel, setSel] = useState<number | null>(initial ?? null);
  const [tab, setTab] = useState<"schedule" | "files">("schedule");
  const [sched, setSched] = useState<Schedule | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pickedFile, setPickedFile] = useState<number | null>(null);

  const reload = useCallback(async () => {
    const qs = await api.queues();
    setQueues(qs);
    return qs;
  }, [api]);

  useEffect(() => {
    reload().then((qs) => setSel((s) => s ?? qs[0]?.id ?? null));
    let off: (() => void) | undefined;
    api.onEvent((e) => { if (e.type === "queue" || e.type === "queueFinished") reload(); }).then((f) => (off = f));
    return () => off?.();
  }, [api, reload]);

  const q = queues.find((x) => x.id === sel) ?? null;
  // load the selected queue's schedule into the form
  useEffect(() => {
    setEnabled(!!q?.schedule);
    setSched(q?.schedule ? { ...q.schedule } : emptySchedule());
    setError(null);
  }, [q?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = q ? q.itemIds.map((id) => downloads.find((d) => d.id === id)).filter((d): d is Download => !!d) : [];

  async function run<T>(f: () => Promise<T>) {
    setError(null);
    try {
      const r = await f();
      await reload();
      return r;
    } catch (e) {
      setError(String(e));
    }
  }

  async function applySchedule() {
    if (!q || !sched) return;
    setSaving(true);
    await run(() => api.setSchedule(q.id, enabled ? sched : null));
    setSaving(false);
  }

  const setS = (patch: Partial<Schedule>) => setSched((prev) => (prev ? { ...prev, ...patch } : prev));
  const move = async (id: number, dir: -1 | 1) => {
    if (!q) return;
    const ids = [...q.itemIds];
    const i = ids.indexOf(id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await run(() => api.queueReorder(q.id, ids));
  };

  return (
    <Dialog title="Queues and scheduler" width="lg" onClose={onClose} footer={<>
      {error && <p role="alert" className="mr-auto self-center text-caption text-danger">{error}</p>}
      <Button onClick={onClose}>Close</Button>
    </>}>
      <div className="flex h-[460px] gap-5">
        {/* queue list */}
        <div className="flex w-48 shrink-0 flex-col gap-2">
          <div role="listbox" aria-label="Queues" className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
            {queues.map((x) => (
              <button key={x.id} role="option" aria-selected={x.id === sel} onClick={() => setSel(x.id)}
                className={"relative flex h-8 items-center gap-2 rounded-md px-3 text-left hover:bg-row-hover " + (x.id === sel ? "bg-row-selected font-semibold" : "")}>
                {x.id === sel && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent" aria-hidden />}
                <ListOrdered className="size-icon shrink-0 text-muted" aria-hidden />
                <span className="flex-1 truncate">{x.name}</span>
                {x.isRunning && <Play className="size-3 text-success" aria-label="running" />}
                {x.schedule && <CalendarClock className="size-3 text-muted" aria-label="scheduled" />}
                <span className="num text-caption text-muted">{x.itemIds.length}</span>
              </button>
            ))}
          </div>
          <form className="flex gap-1" onSubmit={async (e) => {
            e.preventDefault();
            const nq = await run(() => api.createQueue(newName));
            if (nq) { setSel(nq.id); setNewName(""); }
          }}>
            <input aria-label="New queue name" value={newName} placeholder="New queue" onChange={(e) => setNewName(e.target.value)} className={inputClass} />
            <Button type="submit" icon={Plus} aria-label="Create queue" disabled={!newName.trim()} />
          </form>
        </div>

        {q && sched && (
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex items-center gap-2">
              <h3 className="flex-1 truncate text-subtitle font-semibold">{q.name}</h3>
              {q.isRunning
                ? <Button icon={Square} onClick={() => run(() => api.stopQueue(q.id))}>Stop</Button>
                : <Button variant="primary" icon={Play} disabled={!q.itemIds.length} onClick={() => run(() => api.startQueue(q.id))}>Start now</Button>}
              {q.kind === "custom" && <Button variant="subtle" icon={Trash2} aria-label={`Delete queue ${q.name}`} onClick={async () => { await run(() => api.deleteQueue(q.id)); setSel(queues[0]?.id ?? null); }} />}
            </div>
            <p className="text-caption text-muted">{q.isRunning ? "Running. " : ""}{describe(q.schedule)}</p>

            <div role="tablist" className="flex gap-4 border-b border-border">
              {(["schedule", "files"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                  className={"-mb-px border-b-2 px-1 pb-2 " + (tab === t ? "border-accent font-semibold" : "border-transparent text-muted hover:text-text")}>
                  {t === "schedule" ? "Schedule" : `Files (${q.itemIds.length})`}
                </button>
              ))}
            </div>

            {tab === "schedule" && (
              <div role="tabpanel" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
                <CheckRow label="Run this queue on a schedule" checked={enabled} onChange={setEnabled} />
                <fieldset disabled={!enabled} className="flex flex-col gap-3 disabled:opacity-40">
                  <div role="radiogroup" aria-label="How often" className="flex gap-4">
                    {([["periodic", "Repeat"], ["once", "Once"]] as const).map(([m, label]) => (
                      <label key={m} className="flex cursor-pointer items-center gap-2">
                        <input type="radio" name="mode" checked={sched.mode === m} onChange={() => setS({ mode: m })} className="size-4 accent-[var(--accent)]" />
                        {label}
                      </label>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <Field label="Start at">{(id) => <input id={id} type="time" value={sched.startTime ?? ""} onChange={(e) => setS({ startTime: e.target.value || null })} className={inputClass + " num"} />}</Field>
                    <Field label="Stop at (optional)">{(id) => <input id={id} type="time" value={sched.stopTime ?? ""} onChange={(e) => setS({ stopTime: e.target.value || null })} className={inputClass + " num"} />}</Field>
                    {sched.mode === "once" && <Field label="On">{(id) => <input id={id} type="date" value={sched.runDate ?? ""} onChange={(e) => setS({ runDate: e.target.value || null })} className={inputClass + " num"} />}</Field>}
                  </div>
                  {sched.mode === "periodic" && (
                    <div className="flex flex-col gap-1">
                      <span className="text-caption text-muted">Days (none chosen = every day)</span>
                      <div className="flex gap-1">
                        {DAYS.map((d, i) => {
                          const n = i + 1, on = sched.daysOfWeek.includes(n);
                          return (
                            <button key={d} type="button" aria-pressed={on} onClick={() => setSched((prev) => prev && ({ ...prev, daysOfWeek: prev.daysOfWeek.includes(n) ? prev.daysOfWeek.filter((x) => x !== n) : [...prev.daysOfWeek, n] }))}
                              className={"h-8 w-11 rounded-md border text-caption " + (on ? "border-accent bg-accent text-on-accent" : "border-border bg-surface-raised hover:bg-row-hover")}>
                              {d}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-[200px_1fr] items-end gap-3">
                    <Field label="When it's done">
                      {(id) => (
                        <select id={id} value={sched.whenDone} onChange={(e) => setS({ whenDone: e.target.value as WhenDone })} className={inputClass}>
                          {WHEN_DONE.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                        </select>
                      )}
                    </Field>
                    {sched.whenDone === "run_program" && (
                      <div className="flex gap-2">
                        <input aria-label="Program to run" value={sched.programPath ?? ""} onChange={(e) => setS({ programPath: e.target.value || null })} className={inputClass + " font-mono text-caption"} />
                        <Button icon={FolderOpen} aria-label="Choose a program" onClick={async () => { const p = await api.pickProgram(); if (p) setS({ programPath: p }); }} />
                      </div>
                    )}
                  </div>
                  {["sleep", "hibernate", "shutdown", "exit"].includes(sched.whenDone) && (
                    <p className="text-caption text-muted">You get a 60-second countdown with a Cancel button first.</p>
                  )}
                  <CheckRow label="Keep the PC awake while it downloads" checked={sched.keepAwake} onChange={(v) => setS({ keepAwake: v })} />
                </fieldset>
                <div className="mt-auto flex items-center gap-3 border-t border-border pt-3">
                  <label className="flex items-center gap-2">Files at once
                    <input type="number" min={1} max={20} value={q.filesAtOnce} aria-label="Files at once" className={inputClass + " num w-16 text-right"}
                      onChange={(e) => run(() => api.updateQueue(q.id, { filesAtOnce: Math.max(1, Math.min(20, Number(e.target.value) || 1)) }))} />
                  </label>
                  <label className="flex items-center gap-2">Retry failed files every
                    <input type="number" min={1} max={3600} value={q.retryDelayS} aria-label="Retry delay in seconds" className={inputClass + " num w-20 text-right"}
                      onChange={(e) => run(() => api.updateQueue(q.id, { retryDelayS: Math.max(1, Number(e.target.value) || 30) }))} /> s
                  </label>
                  <Button variant="primary" className="ml-auto" loading={saving} onClick={applySchedule}>Save schedule</Button>
                </div>
              </div>
            )}

            {tab === "files" && (
              <div role="tabpanel" className="flex min-h-0 flex-1 flex-col gap-2">
                {files.length === 0 && (
                  <p className="flex-1 rounded-md border border-border px-4 py-6 text-center text-muted">No files yet. Right-click downloads in the list and choose <em>Add to queue</em>.</p>
                )}
                <div role="listbox" aria-label="Files in the queue" hidden={files.length === 0} className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
                  {files.map((d, i) => (
                    <div key={d.id} role="option" aria-selected={pickedFile === d.id} onClick={() => setPickedFile(d.id)}
                      className={"grid h-row grid-cols-[24px_1fr_80px_120px] items-center gap-2 border-b border-border px-3 last:border-b-0 " + (pickedFile === d.id ? "bg-row-selected" : "hover:bg-row-hover")}>
                      <span className="num text-caption text-muted">{i + 1}</span>
                      <span className="truncate" title={d.fileName}>{middle(d.fileName, 56)}</span>
                      <span className="num text-right text-muted">{bytes(d.sizeBytes)}</span>
                      <StatusLabel status={d.status} title={d.errorText ?? undefined} />
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" icon={ArrowUp} disabled={!pickedFile} onClick={() => pickedFile && move(pickedFile, -1)}>Up</Button>
                  <Button size="sm" icon={ArrowDown} disabled={!pickedFile} onClick={() => pickedFile && move(pickedFile, 1)}>Down</Button>
                  <Button size="sm" variant="subtle" icon={Trash2} disabled={!pickedFile} onClick={async () => { if (pickedFile) { await run(() => api.queueRemove([pickedFile])); setPickedFile(null); } }}>Remove from queue</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
