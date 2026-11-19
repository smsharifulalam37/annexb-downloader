// S01 main window: toolbar, category sidebar, download list, detail strip (segments of
// the selected download, the S04 view for now), status bar.

import {
  Activity, ArrowDown, ArrowUp, CalendarClock, CirclePause, Download as DownloadIcon, ExternalLink, FolderOpen, Inbox, Info, Link, ListMinus,
  Check, ListOrdered, ListPlus, ListX, Pause, Play, Plus, Settings2, Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { bytes, eta, middle, percent, speed, when } from "../format";
import type { Download, Queue, Segment, SegmentProgress, Status, WhenDoneRequest } from "../types";
import { useDownloads } from "../useDownloads";
import { Button, Dialog, ProgressBar, SegmentBar, StatusLabel, ToolbarButton, typeIcon } from "../components/ui";
import { AddUrlDialog } from "./AddUrlDialog";
import { OptionsDialog } from "./OptionsDialog";
import { PropertiesDialog } from "./PropertiesDialog";
import { QueuesDialog } from "./QueuesDialog";
import { WhenDoneDialog } from "./WhenDoneDialog";

type Filter = { kind: "all" } | { kind: "unfinished" } | { kind: "finished" } | { kind: "category"; id: number } | { kind: "queue"; id: number };
type SortKey = "name" | "size" | "progress" | "status" | "added";

const isActive = (s: Status) => s === "downloading" || s === "connecting";
const canStart = (d: Download) => d.status !== "done" && !isActive(d.status);
const canPause = (d: Download) => isActive(d.status) || d.status === "queued";

type ColKey = "name" | "size" | "progress" | "status" | "speed" | "eta" | "added";
interface Col { key: ColKey; label: string; width: string; sort: SortKey | null; right?: boolean }
// Widths fit the default 1120 px window with the sidebar open (test X-A2b); the name takes the rest.
const COLUMNS: Col[] = [
  { key: "name", label: "Name", width: "minmax(160px,1fr)", sort: "name" },
  { key: "size", label: "Size", width: "80px", sort: "size", right: true },
  { key: "progress", label: "Progress", width: "130px", sort: "progress" },
  { key: "status", label: "Status", width: "112px", sort: "status" },
  { key: "speed", label: "Speed", width: "88px", sort: null, right: true },
  { key: "eta", label: "Time left", width: "76px", sort: null, right: true },
  { key: "added", label: "Added", width: "64px", sort: "added", right: true },
];
const ROW_H = 32; // h-row
const HEADER_H = 32; // h-8
const OVERSCAN = 8;

function loadHidden(): ColKey[] {
  try { return JSON.parse(localStorage.getItem("dm.hiddenColumns") ?? "[]"); } catch { return []; }
}
function saveHidden(h: ColKey[]) {
  try { localStorage.setItem("dm.hiddenColumns", JSON.stringify(h)); } catch { /* private mode: keep for this session */ }
}

export function MainWindow() {
  const { api, downloads, live, categories } = useDownloads();
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "added", asc: false });
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [defaultDir, setDefaultDir] = useState("");
  const [queues, setQueues] = useState<Queue[]>([]);
  const [showQueues, setShowQueues] = useState<number | true | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [props, setProps] = useState<Download | null>(null);
  const [whenDone, setWhenDone] = useState<WhenDoneRequest | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<ColKey[]>(loadHidden);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const cols = COLUMNS.filter((c) => c.key === "name" || !hidden.includes(c.key));
  const template = { gridTemplateColumns: cols.map((c) => c.width).join(" ") };
  // keep the visible window in step with the list's size
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView((v) => ({ ...v, height: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => { api?.defaultDir().then(setDefaultDir); }, [api, showOptions]);
  const reloadQueues = useCallback(() => api?.queues().then(setQueues), [api]);
  // tray commands, queue changes, and "queue done, shut down?" requests
  useEffect(() => {
    if (!api) return;
    const offs: (() => void)[] = [];
    reloadQueues();
    api.onUiCommand((cmd) => cmd === "add-url" && setAdding(true)).then((f) => offs.push(f));
    api.onEvent((e) => { if (e.type === "queue" || e.type === "queueFinished") reloadQueues(); }).then((f) => offs.push(f));
    api.onWhenDone(setWhenDone).then((f) => offs.push(f));
    return () => offs.forEach((f) => f());
  }, [api, reloadQueues]);

  const catName = useCallback((id: number | null) => categories.find((c) => c.id === id)?.name, [categories]);
  const queueOf = useCallback((id: number) => queues.find((q) => q.itemIds.includes(id)), [queues]);

  const visible = useMemo(() => {
    const inQueue = filter.kind === "queue" ? new Set(queues.find((q) => q.id === filter.id)?.itemIds ?? []) : null;
    const order = filter.kind === "queue" ? queues.find((q) => q.id === filter.id)?.itemIds ?? [] : [];
    const f = downloads.filter((d) =>
      filter.kind === "all" ? true
      : filter.kind === "unfinished" ? d.status !== "done"
      : filter.kind === "finished" ? d.status === "done"
      : filter.kind === "queue" ? inQueue!.has(d.id)
      : d.categoryId === filter.id);
    if (filter.kind === "queue") return f.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)); // queue order
    const val = (d: Download): string | number => {
      switch (sort.key) {
        case "name": return d.fileName.toLowerCase();
        case "size": return d.sizeBytes ?? -1;
        case "progress": return percent(d.downloadedBytes, d.sizeBytes) ?? -1;
        case "status": return d.status;
        case "added": return d.addedAt;
      }
    };
    return [...f].sort((a, b) => {
      const x = val(a), y = val(b);
      const c = x < y ? -1 : x > y ? 1 : b.id - a.id;
      return sort.asc ? c : -c;
    });
  }, [downloads, filter, sort]);

  const sel = useMemo(() => downloads.filter((d) => selected.has(d.id)), [downloads, selected]);
  const single = sel.length === 1 ? sel[0] : null;

  // drop selections that no longer exist
  useEffect(() => {
    setSelected((s) => {
      const ids = new Set(downloads.map((d) => d.id));
      const next = new Set([...s].filter((id) => ids.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [downloads]);

  const act = {
    start: () => api?.start(sel.filter(canStart).map((d) => d.id)),
    pause: () => api?.pause(sel.filter(canPause).map((d) => d.id)),
    stopAll: () => api?.stopAll(),
    remove: () => sel.length && setConfirmDelete(sel.map((d) => d.id)),
    clearFinished: () => {
      const ids = downloads.filter((d) => d.status === "done").map((d) => d.id);
      if (ids.length) api?.remove(ids, false);
    },
    open: () => single && (single.status === "done" ? api?.openFile(single.id) : canStart(single) ? api?.start([single.id]) : api?.pause([single.id])),
    folder: () => single && api?.openFolder(single.id),
    copyLink: () => single && navigator.clipboard?.writeText(single.url).catch(() => {}),
  };

  // global shortcuts
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (adding || confirmDelete || showOptions || showQueues !== null || props || whenDone) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "n") { e.preventDefault(); setAdding(true); }
      else if (e.ctrlKey && k === "r") { e.preventDefault(); act.start(); }
      else if (e.ctrlKey && k === "p") { e.preventDefault(); act.pause(); }
      else if (e.ctrlKey && k === ",") { e.preventDefault(); setShowOptions(true); }
      else if (e.ctrlKey && k === "a" && document.activeElement === listRef.current) { e.preventDefault(); setSelected(new Set(visible.map((d) => d.id))); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function clickRow(e: MouseEvent, d: Download) {
    if (e.shiftKey && anchor != null) {
      const a = visible.findIndex((x) => x.id === anchor), b = visible.findIndex((x) => x.id === d.id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSelected(new Set(visible.slice(lo, hi + 1).map((x) => x.id)));
    } else if (e.ctrlKey) {
      setSelected((s) => { const n = new Set(s); n.has(d.id) ? n.delete(d.id) : n.add(d.id); return n; });
      setAnchor(d.id);
    } else {
      setSelected(new Set([d.id]));
      setAnchor(d.id);
    }
  }

  function listKey(e: KeyboardEvent) {
    if (!visible.length) return;
    const cur = visible.findIndex((d) => d.id === anchor);
    const move = (i: number) => {
      const d = visible[Math.max(0, Math.min(visible.length - 1, i))];
      setSelected(new Set([d.id]));
      setAnchor(d.id);
      const el = listRef.current;
      const idx = visible.indexOf(d);
      if (el && idx >= 0) {
        const top = HEADER_H + idx * ROW_H;
        if (top - HEADER_H < el.scrollTop) el.scrollTop = top - HEADER_H;
        else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
      }
    };
    if (e.key === "ArrowDown") { e.preventDefault(); move(cur + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(cur < 0 ? 0 : cur - 1); }
    else if (e.key === "Home") { e.preventDefault(); move(0); }
    else if (e.key === "End") { e.preventDefault(); move(visible.length - 1); }
    else if (e.key === "Enter") { e.preventDefault(); e.ctrlKey ? act.folder() : act.open(); }
    else if (e.key === "Delete") { e.preventDefault(); act.remove(); }
    else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = document.getElementById(`row-${anchor}`)?.getBoundingClientRect();
      if (r) setMenu({ x: r.left + 40, y: r.bottom });
    }
  }

  const counts = useMemo(() => {
    const byCat = new Map<number, number>();
    for (const d of downloads) if (d.categoryId != null) byCat.set(d.categoryId, (byCat.get(d.categoryId) ?? 0) + 1);
    return { all: downloads.length, unfinished: downloads.filter((d) => d.status !== "done").length, finished: downloads.filter((d) => d.status === "done").length, byCat };
  }, [downloads]);

  const activeCount = downloads.filter((d) => isActive(d.status)).length;
  const totalSpeed = Object.values(live).reduce((a, l) => a + l.speedBps, 0);
  const queuedCount = downloads.filter((d) => d.status === "queued").length;

  const header = (key: SortKey | null, label: string, right = false) => (
    <div key={label} role="columnheader" aria-sort={key && sort.key === key ? (sort.asc ? "ascending" : "descending") : undefined}
      className={"flex items-center " + (right ? "justify-end" : "")}>
      {key ? (
        <button className="flex items-center gap-1 rounded-sm px-1 -mx-1 hover:bg-row-hover"
          onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : key === "name" }))}>
          {label}
          {sort.key === key && (sort.asc ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
        </button>
      ) : label}
    </div>
  );

  return (
    <div className="flex h-screen flex-col bg-bg text-text">
      {/* toolbar */}
      <div role="toolbar" aria-label="Downloads" className="flex h-toolbar shrink-0 items-center gap-1 border-b border-border bg-surface px-2">
        <ToolbarButton icon={Plus} label="Add URL" shortcut="Ctrl+N" onClick={() => setAdding(true)} disabled={!api} />
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolbarButton icon={Play} label="Resume" shortcut="Ctrl+R" onClick={act.start} disabled={!sel.some(canStart)} />
        <ToolbarButton icon={Pause} label="Pause" shortcut="Ctrl+P" onClick={act.pause} disabled={!sel.some(canPause)} />
        <ToolbarButton icon={CirclePause} label="Pause all" onClick={act.stopAll} disabled={!activeCount} />
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolbarButton icon={Trash2} label="Delete" shortcut="Del" onClick={act.remove} disabled={!sel.length} />
        <ToolbarButton icon={ListX} label="Clear done" onClick={act.clearFinished} disabled={!counts.finished} />
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolbarButton icon={FolderOpen} label="Folder" shortcut="Ctrl+Enter" onClick={act.folder} disabled={!single} />
        <div className="mx-1 h-6 w-px bg-border" />
        <ToolbarButton icon={CalendarClock} label="Scheduler" onClick={() => setShowQueues(true)} disabled={!api} />
        <ToolbarButton icon={Settings2} label="Options" shortcut="Ctrl+," onClick={() => setShowOptions(true)} disabled={!api} />
        {api?.isFake && <span className="ml-auto mr-2 rounded-sm bg-row-selected px-2 py-0.5 text-caption text-muted">Browser preview: simulated downloads</span>}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* sidebar */}
        <nav aria-label="Filters" className="w-sidebar shrink-0 overflow-y-auto border-r border-border bg-surface py-2">
          {([["all", "All downloads", counts.all], ["unfinished", "Unfinished", counts.unfinished], ["finished", "Finished", counts.finished]] as const).map(([kind, label, n]) => (
            <SideItem key={kind} label={label} count={n} active={filter.kind === kind} onClick={() => setFilter({ kind } as Filter)} />
          ))}
          <div className="mt-3 mb-1 px-4 text-caption text-muted">Categories</div>
          {categories.map((c) => (
            <SideItem key={c.id} label={c.name} count={counts.byCat.get(c.id) ?? 0} icon={typeIcon(c.name)}
              active={filter.kind === "category" && filter.id === c.id} onClick={() => setFilter({ kind: "category", id: c.id })} />
          ))}
          <div className="mt-3 mb-1 flex items-center px-4 text-caption text-muted">
            <span className="flex-1">Queues</span>
            <button className="rounded-sm px-1 hover:bg-row-hover" aria-label="Manage queues" title="Manage queues" onClick={() => setShowQueues(true)}><Settings2 className="size-3" aria-hidden /></button>
          </div>
          {queues.map((q) => (
            <SideItem key={`q${q.id}`} label={q.isRunning ? `${q.name} (running)` : q.name} count={q.itemIds.length} icon={q.isRunning ? Play : ListOrdered}
              active={filter.kind === "queue" && filter.id === q.id} onClick={() => setFilter({ kind: "queue", id: q.id })} />
          ))}
        </nav>

        {/* list */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div role="grid" aria-label="Downloads" aria-multiselectable="true" aria-rowcount={visible.length + 1} ref={listRef} tabIndex={0} onKeyDown={listKey}
            onScroll={(e) => { const t = e.currentTarget.scrollTop; setView((v) => (Math.abs(v.top - t) < ROW_H / 2 ? v : { ...v, top: t })); }}
            className="min-h-0 flex-1 overflow-auto focus-visible:outline-none">
            <div role="row" aria-rowindex={1} style={template} title="Right-click to choose columns"
              onContextMenu={(e) => { e.preventDefault(); setHeaderMenu({ x: e.clientX, y: e.clientY }); }}
              className="sticky top-0 z-10 grid h-8 items-center gap-3 border-b border-border bg-bg px-4 text-caption text-muted">
              {cols.map((c) => header(c.sort, c.label, c.right))}
            </div>
            {(() => {
              // Only the rows on screen (plus a few) are rendered: the list stays smooth with 10,000+.
              const start = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
              const end = Math.min(visible.length, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);
              return (
                <>
                  {start > 0 && <div style={{ height: start * ROW_H }} aria-hidden />}
                  {visible.slice(start, end).map((d, i) => (
                    <Row key={d.id} d={d} index={start + i} cols={cols} template={template} live={live[d.id]} category={catName(d.categoryId)} selected={selected.has(d.id)}
                      onClick={(e) => clickRow(e, d)} onDoubleClick={() => { setSelected(new Set([d.id])); act.open(); }}
                      onContextMenu={(e) => { e.preventDefault(); if (!selected.has(d.id)) { setSelected(new Set([d.id])); setAnchor(d.id); } setMenu({ x: e.clientX, y: e.clientY }); }} />
                  ))}
                  {end < visible.length && <div style={{ height: (visible.length - end) * ROW_H }} aria-hidden />}
                </>
              );
            })()}
            {!visible.length && <Empty filtered={filter.kind !== "all" && downloads.length > 0} onAdd={() => setAdding(true)} onShowAll={() => setFilter({ kind: "all" })} />}
          </div>
          {single && api && <DetailStrip d={single} live={live[single.id]} api={api} />}
        </div>
      </div>

      {/* status bar */}
      <div role="status" className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-surface px-4 text-caption text-muted">
        <span className="num">{activeCount} active</span>
        <span className="num flex items-center gap-1"><DownloadIcon className="size-3" aria-hidden />{speed(totalSpeed)}</span>
        <span className="num">{queuedCount} queued</span>
        <span className="ml-auto">{sel.length > 1 ? `${sel.length} selected` : ""}</span>
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          { label: single?.status === "done" ? "Open" : "Resume", icon: single?.status === "done" ? ExternalLink : Play, hint: "Enter", disabled: !single || (single.status !== "done" && !canStart(single)), run: act.open },
          { label: "Open folder", icon: FolderOpen, hint: "Ctrl+Enter", disabled: !single, run: act.folder },
          { label: "Copy link", icon: Link, disabled: !single, run: act.copyLink },
          { label: "Show progress", icon: Activity, disabled: !single || single.status === "done", run: () => single && api?.showProgress(single.id) },
          null,
          { label: "Resume", icon: Play, hint: "Ctrl+R", disabled: !sel.some(canStart), run: act.start },
          { label: "Pause", icon: Pause, hint: "Ctrl+P", disabled: !sel.some(canPause), run: act.pause },
          null,
          null,
          ...queues.map((q) => ({ label: `Add to ${q.name}`, icon: ListPlus, disabled: !sel.length || sel.every((d) => queueOf(d.id)?.id === q.id), run: () => api && api.queueAdd(q.id, sel.map((d) => d.id)).then(reloadQueues) })),
          { label: "Remove from queue", icon: ListMinus, disabled: !sel.some((d) => queueOf(d.id)), run: () => api && api.queueRemove(sel.map((d) => d.id)).then(reloadQueues) },
          null,
          { label: "Properties…", icon: Info, disabled: !single, run: () => single && setProps(single) },
          { label: "Delete", icon: Trash2, hint: "Del", danger: true, run: act.remove },
        ]} />
      )}
      {headerMenu && (
        <ContextMenu x={headerMenu.x} y={headerMenu.y} onClose={() => setHeaderMenu(null)} items={COLUMNS.filter((c) => c.key !== "name").map((c) => ({
          label: c.label, icon: Check, checked: !hidden.includes(c.key),
          run: () => { const next = hidden.includes(c.key) ? hidden.filter((k) => k !== c.key) : [...hidden, c.key]; setHidden(next); saveHidden(next); },
        }))} />
      )}
      {showQueues !== null && api && <QueuesDialog api={api} downloads={downloads} initial={typeof showQueues === "number" ? showQueues : filter.kind === "queue" ? filter.id : undefined} onClose={() => { setShowQueues(null); reloadQueues(); }} />}
      {showOptions && api && <OptionsDialog api={api} onClose={() => setShowOptions(false)} />}
      {props && api && <PropertiesDialog api={api} d={props} onClose={() => setProps(null)} />}
      {whenDone && api && <WhenDoneDialog api={api} req={whenDone} onClose={() => setWhenDone(null)} />}
      {adding && api && <AddUrlDialog api={api} categories={categories} defaultDir={defaultDir} onClose={() => setAdding(false)} />}
      {confirmDelete && api && <DeleteDialog ids={confirmDelete} downloads={downloads} onClose={() => setConfirmDelete(null)}
        onConfirm={async (files) => { await api.remove(confirmDelete, files); setConfirmDelete(null); }} />}
    </div>
  );
}

function SideItem({ label, count, active, onClick, icon: Icon }: { label: string; count: number; active: boolean; onClick: () => void; icon?: ReturnType<typeof typeIcon> }) {
  return (
    <button onClick={onClick} aria-current={active || undefined}
      className={"relative flex h-7 w-full items-center gap-2 px-4 text-left text-body hover:bg-row-hover " + (active ? "bg-row-selected font-semibold" : "")}>
      {active && <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-accent" aria-hidden />}
      {Icon && <Icon className="size-icon shrink-0 text-muted" aria-hidden />}
      <span className="flex-1 truncate">{label}</span>
      <span className="sr-only">, </span>
      <span className="num text-caption text-muted">{count}</span>
    </button>
  );
}

function Row({ d, index, cols, template, live, category, selected, onClick, onDoubleClick, onContextMenu }: {
  d: Download; index: number; cols: Col[]; template: { gridTemplateColumns: string };
  live?: { speedBps: number; etaS: number | null }; category?: string; selected: boolean;
  onClick: (e: MouseEvent) => void; onDoubleClick: () => void; onContextMenu: (e: MouseEvent) => void;
}) {
  const Icon = typeIcon(category);
  const pct = d.status === "done" ? 100 : percent(d.downloadedBytes, d.sizeBytes);
  const cell = (k: ColKey) => {
    switch (k) {
      case "name": return (
        <div key={k} role="gridcell" className="flex min-w-0 items-center gap-2" title={d.fileName}>
          <Icon className="size-icon shrink-0 text-muted" aria-hidden />
          <span className="truncate">{middle(d.fileName, 72)}</span>
        </div>);
      case "size": return <div key={k} role="gridcell" className="num text-right text-muted">{bytes(d.sizeBytes)}</div>;
      case "progress": return (
        <div key={k} role="gridcell" className="flex items-center gap-2">
          <ProgressBar value={pct} status={d.status} name={`Progress of ${d.fileName}`} label={pct == null ? undefined : `${Math.round(pct)}%`} />
          <span className="num w-9 shrink-0 text-right text-caption text-muted">{d.status === "done" ? "" : pct == null ? "" : `${Math.floor(pct)}%`}</span>
        </div>);
      case "status": return <div key={k} role="gridcell" className="min-w-0 truncate"><StatusLabel status={d.status} title={d.errorText ?? undefined} /></div>;
      case "speed": return <div key={k} role="gridcell" className="num text-right">{isActive(d.status) ? speed(live?.speedBps) : ""}</div>;
      case "eta": return <div key={k} role="gridcell" className="num text-right">{isActive(d.status) ? eta(live?.etaS) : ""}</div>;
      case "added": return <div key={k} role="gridcell" className="num text-right text-muted">{when(d.addedAt)}</div>;
    }
  };
  return (
    <div id={`row-${d.id}`} role="row" aria-rowindex={index + 2} aria-selected={selected} style={template} onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
      className={"grid h-row items-center gap-3 px-4 text-body select-none " + (selected ? "bg-row-selected" : "hover:bg-row-hover")}>
      {cols.map((c) => cell(c.key))}
    </div>
  );
}

function DetailStrip({ d, live, api }: { d: Download; live?: { speedBps: number; etaS: number | null; connections: number; segments: SegmentProgress[] }; api: { get: (id: number) => Promise<{ segments: Segment[] }> } }) {
  const [saved, setSaved] = useState<Segment[]>([]);
  useEffect(() => {
    let stale = false;
    if (!live) api.get(d.id).then((r) => !stale && setSaved(r.segments));
    return () => { stale = true; };
  }, [d.id, d.status, live === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const size = d.sizeBytes ?? 0;
  const segments: SegmentProgress[] = live?.segments.length ? live.segments
    : d.status === "done" ? [{ id: 0, start: 0, end: size - 1, downloaded: size }]
    : saved.length ? saved : size && d.downloadedBytes ? [{ id: 0, start: 0, end: size - 1, downloaded: d.downloadedBytes }] : [];
  const stat = (label: string, value: string, title?: string) => (
    <div className="min-w-0"><div className="text-caption text-muted">{label}</div><div className="num truncate" title={title ?? value}>{value}</div></div>
  );
  return (
    <section aria-label="Selected download" className="shrink-0 border-t border-border bg-surface px-4 py-3">
      <div className="mb-2 flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold" title={d.fileName}>{d.fileName}</h2>
        <StatusLabel status={d.status} />
      </div>
      {size > 0 ? <SegmentBar size={size} segments={segments} status={d.status} /> : <ProgressBar value={null} status={d.status} />}
      <div className="mt-3 grid grid-cols-[repeat(6,minmax(0,1fr))] gap-4 text-body">
        {stat("Downloaded", `${bytes(d.downloadedBytes)} of ${bytes(d.sizeBytes)}`)}
        {stat("Speed", isActive(d.status) ? speed(live?.speedBps) : "—")}
        {stat("Time left", isActive(d.status) ? eta(live?.etaS) : "—")}
        {stat("Connections", isActive(d.status) ? String(live?.connections ?? 0) : "—")}
        {stat("Resume", d.resumable == null ? "Unknown" : d.resumable ? "Supported" : "Not supported")}
        {stat("Save to", d.saveDir)}
      </div>
      {d.status === "error" && d.errorText && <p className="mt-2 text-caption text-danger">{d.errorText}</p>}
      <p className="mt-2 truncate font-mono text-caption text-muted" title={d.url}>{d.url}</p>
    </section>
  );
}

function Empty({ filtered, onAdd, onShowAll }: { filtered: boolean; onAdd: () => void; onShowAll: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-20 text-center">
      <Inbox className="size-10 text-muted" strokeWidth={1.25} aria-hidden />
      {filtered ? (
        <>
          <p className="text-subtitle font-semibold">Nothing here</p>
          <Button onClick={onShowAll}>Show all downloads</Button>
        </>
      ) : (
        <>
          <p className="text-subtitle font-semibold">Nothing here yet</p>
          <p className="max-w-80 text-muted">Paste a link, or click any download in your browser. Annexb Downloader takes it from there.</p>
          <Button variant="primary" icon={Plus} onClick={onAdd}>Add URL</Button>
        </>
      )}
    </div>
  );
}

type MenuItem = { label: string; icon: ReturnType<typeof typeIcon>; hint?: string; disabled?: boolean; danger?: boolean; checked?: boolean; run: () => void } | null;

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[role^=menuitem]:not([disabled])")?.focus();
    const close = () => onClose();
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("blur", close); window.removeEventListener("resize", close); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 248), top = Math.min(y, window.innerHeight - items.length * 28 - 16);
  const onKey = (e: KeyboardEvent) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not([disabled])") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") onClose();
    if (e.key === "ArrowDown") { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
  };
  return (
    <div className="fixed inset-0 z-40" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div ref={ref} role="menu" onKeyDown={onKey} onMouseDown={(e) => e.stopPropagation()} style={{ left, top }}
        className="absolute w-60 rounded-md border border-border bg-surface-raised py-1 shadow-flyout">
        {items.map((it, i) => it === null ? <div key={i} className="my-1 h-px bg-border" role="separator" /> : (
          <button key={i} role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={it.checked} disabled={it.disabled} onClick={() => { onClose(); it.run(); }}
            className={"flex h-7 w-full items-center gap-2 px-3 text-left text-body hover:bg-row-hover focus:bg-row-hover focus:outline-none disabled:opacity-40 " + (it.danger ? "text-danger" : "")}>
            <it.icon className={"size-icon shrink-0" + (it.checked === false ? " invisible" : "")} aria-hidden />
            <span className="flex-1">{it.label}</span>
            {it.hint && <span className="text-caption text-muted">{it.hint}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function DeleteDialog({ ids, downloads, onClose, onConfirm }: { ids: number[]; downloads: Download[]; onClose: () => void; onConfirm: (files: boolean) => Promise<void> }) {
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const items = downloads.filter((d) => ids.includes(d.id));
  const anyDone = items.some((d) => d.status === "done");
  const title = items.length === 1 ? `Delete "${middle(items[0].fileName, 40)}"?` : `Delete ${items.length} downloads?`;
  return (
    <Dialog title={title} width="sm" onClose={onClose} footer={<>
      <Button onClick={onClose} data-autofocus>Cancel</Button>
      <Button variant="danger" loading={busy} onClick={async () => { setBusy(true); await onConfirm(files); }}>Delete</Button>
    </>}>
      <p className="text-muted">They leave the list, and any half-finished parts are deleted. Finished files stay unless you tick the box.</p>
      {anyDone && (
        <label className="mt-3 flex items-center gap-2">
          <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} className="size-4 accent-[var(--accent)]" />
          Also delete the downloaded files from disk
        </label>
      )}
    </Dialog>
  );
}
