const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 5.7 GB, 812 MB, 18.4 MB, 940 KB (binary units, like Windows Explorer). */
export function bytes(n: number | null | undefined): string {
  if (n == null) return "—";
  let v = n;
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 100 ? 0 : 1;
  return `${v.toFixed(digits)} ${UNITS[i]}`;
}

export function speed(bps: number | null | undefined): string {
  if (!bps) return "—";
  return `${bytes(bps)}/s`;
}

/** 0:42, 3:12, 1 h 04 m, 2 d 3 h */
export function eta(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return "—";
  if (s < 3600) return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} m`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}

export function percent(done: number, size: number | null): number | null {
  if (!size) return null;
  return Math.min(100, (done / size) * 100);
}

export function when(ms: number | null): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Middle ellipsis keeps the extension visible: "a-very-long-na…final.zip" */
export function middle(name: string, max = 64): string {
  if (name.length <= max) return name;
  const keepEnd = Math.min(16, Math.floor(max / 3));
  return `${name.slice(0, max - keepEnd - 1)}…${name.slice(-keepEnd)}`;
}
