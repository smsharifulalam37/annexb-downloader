// Node port of replica-brand's sweep.py (no Python on this PC). Finds anything of the
// original left in the codebase: its names (also inside identifiers), domains and brand
// colours, in file contents and file names. Exits 1 if anything is found.
//   node scripts/tools/sweep.mjs . --config replica/brand.json [--include-replica] [--json]

import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

const SKIP_DIRS = new Set([".git", "node_modules", ".next", ".nuxt", ".svelte-kit", "dist", "build", "out", ".vercel", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "venv", "Pods", ".expo", "DerivedData", ".gradle", "target", "gen", "test-results", "playwright-report", "testdata"]);
const SKIP_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "Podfile.lock", "Cargo.lock", "poetry.lock"]);
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".pdf", ".zip", ".gz", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".mp4", ".mov", ".mp3", ".wav", ".avif", ".heic", ".psd", ".sketch", ".fig", ".jar", ".so", ".dylib", ".exe", ".dll", ".db"]);
const HEX = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g;
const normHex = (h) => { h = h.toLowerCase().replace("#", ""); return "#" + (h.length === 3 ? [...h].map((c) => c + c).join("") : h); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function sweep(root, { avoid = [], domains = [], colors = [], includeReplica = false, maxSize = 2_000_000 } = {}) {
  const pats = [
    ...avoid.map((n) => n.trim()).filter(Boolean).map((n) => ["name", n, new RegExp(n.split(/[\s_-]+/).filter(Boolean).map(esc).join("[\\s_-]?"), "i")]),
    ...domains.map((d) => d.trim().toLowerCase()).filter(Boolean).map((d) => ["domain", d, new RegExp(esc(d), "i")]),
  ];
  const cols = new Set(colors.map((c) => c.trim()).filter((c) => /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(c)).map(normHex));
  const hits = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, ent.name), rel = relative(root, p).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || (ent.name === "replica" && dir === root && !includeReplica)) continue;
        for (const [kind, label, rx] of pats) if (kind === "name" && rx.test(ent.name)) hits.push({ file: rel + "/", line: 0, kind: "path", match: label, text: "folder name" });
        walk(p);
        continue;
      }
      if (SKIP_FILES.has(ent.name)) continue;
      for (const [kind, label, rx] of pats) if (kind === "name" && rx.test(ent.name)) hits.push({ file: rel, line: 0, kind: "path", match: label, text: "file name" });
      if (BINARY_EXT.has(extname(ent.name).toLowerCase())) continue;
      let buf;
      try { if (statSync(p).size > maxSize) continue; buf = readFileSync(p); } catch { continue; }
      if (buf.subarray(0, 4096).includes(0)) continue;
      buf.toString("utf8").split(/\r?\n/).forEach((line, i) => {
        for (const [kind, label, rx] of pats) if (rx.test(line)) hits.push({ file: rel, line: i + 1, kind, match: label, text: line.trim().slice(0, 160) });
        if (cols.size) for (const m of line.matchAll(HEX)) if (cols.has(normHex(m[0]))) hits.push({ file: rel, line: i + 1, kind: "color", match: normHex(m[0]), text: line.trim().slice(0, 160) });
      });
    }
  };
  walk(root);
  return hits;
}

if (process.argv[1]?.endsWith("sweep.mjs")) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const root = args.find((a, i) => !a.startsWith("--") && !["--config", "--avoid", "--domains", "--colors"].includes(args[i - 1])) ?? ".";
  const list = (v) => (v ?? "").split(",").filter((x) => x.trim());
  let avoid = list(opt("--avoid")), domains = list(opt("--domains")), colors = list(opt("--colors"));
  if (opt("--config")) {
    const cfg = JSON.parse(readFileSync(opt("--config"), "utf8"));
    avoid = [...avoid, ...(cfg.avoid ?? [])]; domains = [...domains, ...(cfg.domains ?? [])]; colors = [...colors, ...(cfg.colors ?? [])];
  }
  if (!avoid.length && !domains.length && !colors.length) { console.error("sweep: nothing to look for"); process.exit(2); }
  const hits = sweep(root, { avoid, domains, colors, includeReplica: args.includes("--include-replica") });
  if (args.includes("--json")) console.log(JSON.stringify(hits, null, 2));
  else if (!hits.length) console.log("Clean. Nothing of the original's name, domain or colours found.");
  else {
    for (const h of hits) console.log(`${h.kind.padEnd(7)} ${h.match.slice(0, 18).padEnd(18)} ${h.line ? `${h.file}:${h.line}` : h.file}  ${h.text}`);
    const by = {}; for (const h of hits) by[h.kind] = (by[h.kind] ?? 0) + 1;
    console.log(`\n${hits.length} hits (${Object.entries(by).sort().map(([k, n]) => `${k} ${n}`).join(", ")}). Replace every one before you launch.`);
  }
  process.exit(hits.length ? 1 : 0);
}
