// Primitives from replica/design/components.md. Tokens only: no raw hex or px values.

import {
  AppWindow, ArrowDown, CircleAlert, CircleCheck, Clock, File, FileArchive, FileText, Image, LoaderCircle,
  Music, Pause, Video, X, type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { SegmentProgress, Status } from "../types";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------------------------------------------------------------- Button

type Variant = "primary" | "secondary" | "subtle" | "danger";
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "sm" | "md";
  icon?: LucideIcon;
  loading?: boolean;
}

export function Button({ variant = "secondary", size = "md", icon: Icon, loading, className, children, disabled, ...rest }: ButtonProps) {
  const v: Record<Variant, string> = {
    primary: "bg-accent text-on-accent font-semibold hover:brightness-110 active:brightness-95",
    secondary: "bg-surface-raised text-text border border-border hover:bg-row-hover active:bg-row-selected",
    subtle: "text-text hover:bg-row-hover active:bg-row-selected",
    danger: "bg-danger text-on-accent font-semibold hover:brightness-110",
  };
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-md whitespace-nowrap transition-[background-color,filter] duration-100",
        "disabled:opacity-40 disabled:pointer-events-none",
        size === "md" ? "h-control px-3 text-body" : "h-control-sm px-2 text-caption",
        v[variant],
        className,
      )}
    >
      {loading ? <LoaderCircle className="size-icon animate-spin" aria-hidden /> : Icon && <Icon className="size-icon" aria-hidden />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- Toolbar button

interface ToolbarButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  pressed?: boolean;
}

export function ToolbarButton({ icon: Icon, label, shortcut, pressed, className, ...rest }: ToolbarButtonProps) {
  return (
    <button
      {...rest}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={pressed}
      className={cx(
        "flex flex-col items-center justify-center gap-0.5 min-w-14 h-10 px-2 rounded-md text-caption text-text",
        "hover:bg-row-hover active:bg-row-selected disabled:opacity-40 disabled:pointer-events-none",
        pressed && "bg-row-selected",
        className,
      )}
    >
      <Icon className="size-icon-toolbar" strokeWidth={1.75} aria-hidden />
      <span>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- Progress

const fill: Record<Status, string> = {
  queued: "bg-progress-active",
  connecting: "bg-progress-active",
  downloading: "bg-progress-active",
  paused: "bg-progress-paused",
  error: "bg-progress-error",
  done: "bg-progress-done",
};

export function ProgressBar({ value, status, label, name, className }: { value: number | null; status: Status; label?: string; name?: string; className?: string }) {
  const indeterminate = value == null && (status === "downloading" || status === "connecting");
  return (
    <div
      role="progressbar"
      aria-label={name ?? "Progress"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value == null ? undefined : Math.round(value)}
      aria-valuetext={label}
      className={cx("relative h-1 w-full overflow-hidden rounded-full bg-progress-track", className)}
    >
      {indeterminate ? (
        <div className={cx("progress-fill absolute inset-y-0 w-[30%] rounded-full animate-[indeterminate_1.4s_ease-in-out_infinite]", fill[status])} />
      ) : (
        <div className={cx("progress-fill h-full rounded-full transition-[width] duration-200 ease-linear", fill[status])} style={{ width: `${value ?? 0}%` }} />
      )}
    </div>
  );
}

/** S04: one track, a block per segment placed by byte range. */
export function SegmentBar({ size, segments, status }: { size: number; segments: SegmentProgress[]; status: Status }) {
  return (
    <div
      role="img"
      aria-label={`${segments.length} segments`}
      className="relative h-3 w-full overflow-hidden rounded-sm bg-progress-track"
    >
      {segments.map((s) => {
        const left = (s.start / size) * 100;
        const width = (s.downloaded / size) * 100;
        return (
          <div
            key={s.id}
            className={cx("progress-fill absolute inset-y-0 transition-[width] duration-200 ease-linear", fill[status])}
            style={{ left: `${left}%`, width: `${width}%` }}
          />
        );
      })}
      {segments.map((s) =>
        s.start === 0 ? null : (
          <div key={`b${s.id}`} className="absolute inset-y-0 w-px bg-bg/70" style={{ left: `${(s.start / size) * 100}%` }} />
        ),
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Status + type icons

const statusIcon: Record<Status, { icon: LucideIcon; label: string; tone: string; spin?: boolean }> = {
  queued: { icon: Clock, label: "Queued", tone: "text-muted" },
  connecting: { icon: LoaderCircle, label: "Connecting", tone: "text-info", spin: true },
  downloading: { icon: ArrowDown, label: "Downloading", tone: "text-info" },
  paused: { icon: Pause, label: "Paused", tone: "text-warning" },
  error: { icon: CircleAlert, label: "Error", tone: "text-danger" },
  done: { icon: CircleCheck, label: "Done", tone: "text-success" },
};

export function StatusLabel({ status, title }: { status: Status; title?: string }) {
  const s = statusIcon[status];
  const Icon = s.icon;
  return (
    <span className={cx("inline-flex items-center gap-1.5", s.tone)} title={title}>
      <Icon className={cx("size-icon shrink-0", s.spin && "animate-spin motion-reduce:animate-none")} aria-hidden />
      <span>{s.label}</span>
    </span>
  );
}

const typeIcons: Record<string, LucideIcon> = {
  Compressed: FileArchive,
  Documents: FileText,
  Music,
  Video,
  Programs: AppWindow,
  Images: Image,
};
export function typeIcon(category: string | undefined): LucideIcon {
  return (category && typeIcons[category]) || File;
}

// ---------------------------------------------------------------- Dialog

export function Dialog({
  title, onClose, children, footer, width = "md",
}: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: "sm" | "md" | "lg" }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    // Focus order: an element marked data-autofocus, else the first field, else the first footer button.
    const target = el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector<HTMLElement>("input, select, textarea") ?? el?.querySelector<HTMLElement>("[data-footer] button");
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && el) {
        // keep focus inside the dialog
        const items = [...el.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((n) => !n.hasAttribute("disabled"));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [onClose]);
  const w = { sm: "w-dialog-sm", md: "w-dialog-md", lg: "w-dialog-lg" }[width];
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 animate-[fade_167ms_ease-out]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={cx(w, "max-w-[calc(100vw-32px)] rounded-lg border border-border bg-surface-raised shadow-dialog animate-[rise_167ms_cubic-bezier(0,0,0,1)]")}>
        <div className="flex items-center justify-between px-6 pt-5 pb-2">
          <h2 id={titleId} className="text-subtitle font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-md text-muted hover:bg-row-hover">
            <X className="size-icon" aria-hidden />
          </button>
        </div>
        <div className="px-6 pb-5">{children}</div>
        {footer && <div data-footer className="flex justify-end gap-2 rounded-b-lg border-t border-border bg-surface px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Form fields

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId();
  const msgId = `${id}-msg`;
  const msg = error || hint;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-caption text-muted">{label}</label>
      {children(id, msg ? msgId : undefined)}
      {msg && <p id={msgId} className={cx("text-caption", error ? "text-danger" : "text-muted")}>{msg}</p>}
    </div>
  );
}

export const inputClass =
  "h-control w-full rounded-sm border border-border-input bg-bg px-2 text-body text-text placeholder:text-muted " +
  "focus-visible:outline-2 focus-visible:outline-focus aria-[invalid=true]:border-danger disabled:bg-surface";
