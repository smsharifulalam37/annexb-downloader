// Node port of replica-diff's imgdiff.py (no Python on this PC). Same algorithm: scale both
// to the same width (default 480, nearest neighbour), grey, edge map (threshold 40), a
// 12-column grid of square cells, compare each non-empty cell's edge density, flag cells
// under 0.6 similarity. Layout mode only ignores colour, so a rebrand doesn't count.
//   node scripts/tools/imgdiff.mjs original.png clone.png [--out diff.png] [--json] [--mode pixel]

import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Returns { width, height, rows } with rows[y][x] = [r, g, b]; alpha over white. */
export function readPng(path) {
  const data = readFileSync(path);
  if (!data.subarray(0, 8).equals(SIG)) throw new Error(`${path} is not a PNG`);
  let pos = 8, ihdr, plte, trns;
  const idat = [];
  while (pos + 8 <= data.length) {
    const len = data.readUInt32BE(pos), type = data.toString("latin1", pos + 4, pos + 8);
    const chunk = data.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") ihdr = { w: chunk.readUInt32BE(0), h: chunk.readUInt32BE(4), depth: chunk[8], color: chunk[9], interlace: chunk[12] };
    else if (type === "PLTE") plte = chunk;
    else if (type === "tRNS") trns = chunk;
    else if (type === "IDAT") idat.push(chunk);
    else if (type === "IEND") break;
  }
  if (!ihdr) throw new Error(`${path} has no IHDR`);
  if (ihdr.interlace) throw new Error(`${path} is interlaced; re-save it without interlacing`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.color];
  if (!channels) throw new Error(`unsupported colour type ${ihdr.color}`);
  const { w, h, depth, color } = ihdr;
  const bits = depth * channels, bpp = Math.max(1, bits >> 3), stride = Math.ceil((w * bits) / 8);
  const raw = inflateSync(Buffer.concat(idat));
  const rows = [];
  let prev = new Uint8Array(stride), p = 0;
  const scale = depth < 8 ? Math.floor(255 / ((1 << depth) - 1)) : 1;
  const over = (r, g, b, a) => (a === 255 ? [r, g, b] : [((r * a + 255 * (255 - a)) / 255) | 0, ((g * a + 255 * (255 - a)) / 255) | 0, ((b * a + 255 * (255 - a)) / 255) | 0]);
  for (let y = 0; y < h; y++) {
    const ft = raw[p], line = Uint8Array.from(raw.subarray(p + 1, p + 1 + stride));
    p += 1 + stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? line[i - bpp] : 0, up = prev[i], ul = i >= bpp ? prev[i - bpp] : 0;
      if (ft === 1) line[i] = (line[i] + left) & 255;
      else if (ft === 2) line[i] = (line[i] + up) & 255;
      else if (ft === 3) line[i] = (line[i] + ((left + up) >> 1)) & 255;
      else if (ft === 4) line[i] = (line[i] + paeth(left, up, ul)) & 255;
      else if (ft !== 0) throw new Error(`unknown filter ${ft}`);
    }
    prev = line;
    const n = w * channels, s = new Array(n);
    if (depth === 8) for (let i = 0; i < n; i++) s[i] = line[i];
    else if (depth === 16) for (let i = 0; i < n; i++) s[i] = line[2 * i];
    else {
      const per = 8 / depth, mask = (1 << depth) - 1;
      let k = 0;
      for (const byte of line) for (let j = 0; j < per && k < n; j++) s[k++] = (byte >> (8 - depth * (j + 1))) & mask;
    }
    const row = [];
    if (color === 0) for (const v of s) row.push([v * scale, v * scale, v * scale]);
    else if (color === 2) for (let i = 0; i < n; i += 3) row.push([s[i], s[i + 1], s[i + 2]]);
    else if (color === 3) for (const idx of s) row.push(over(plte[idx * 3] ?? 0, plte[idx * 3 + 1] ?? 0, plte[idx * 3 + 2] ?? 0, trns && idx < trns.length ? trns[idx] : 255));
    else if (color === 4) for (let i = 0; i < n; i += 2) row.push(over(s[i], s[i], s[i], s[i + 1]));
    else for (let i = 0; i < n; i += 4) row.push(over(s[i], s[i + 1], s[i + 2], s[i + 3]));
    rows.push(row);
  }
  return { width: w, height: h, rows };
}

export function writePng(path, width, height, rows) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  let o = 0;
  for (const row of rows) { raw[o++] = 0; for (const [r, g, b] of row) { raw[o++] = r; raw[o++] = g; raw[o++] = b; } }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, body) => { const t = Buffer.from(type, "latin1"); const len = Buffer.alloc(4); len.writeUInt32BE(body.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, body]))); return Buffer.concat([len, t, body, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(path, Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]));
}

function resize(rows, w, h, nw, nh) {
  const xs = Array.from({ length: nw }, (_, x) => Math.min(w - 1, Math.floor((x * w) / nw)));
  const ys = Array.from({ length: nh }, (_, y) => Math.min(h - 1, Math.floor((y * h) / nh)));
  return ys.map((y) => xs.map((x) => rows[y][x]));
}
function toWidth(img, target) {
  if (img.width === target) return img;
  const nh = Math.max(1, Math.round((img.height * target) / img.width));
  return { width: target, height: nh, rows: resize(img.rows, img.width, img.height, target, nh) };
}
const grayOf = (rows) => rows.map((row) => row.map(([r, g, b]) => Math.floor((299 * r + 587 * g + 114 * b) / 1000)));
function edges(g, t) {
  const h = g.length, w = h ? g[0].length : 0;
  return g.map((row, y) => {
    const below = y + 1 < h ? g[y + 1] : row;
    return row.map((v, x) => (Math.abs((x + 1 < w ? row[x + 1] : v) - v) + Math.abs(below[x] - v) > t ? 1 : 0));
  });
}
function regionsOf(flags, nr, nc) {
  const seen = new Set(), out = [];
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    if (!flags[r][c] || seen.has(`${r},${c}`)) continue;
    const stack = [[r, c]], cells = [];
    seen.add(`${r},${c}`);
    while (stack.length) {
      const [cr, cc] = stack.pop();
      cells.push([cr, cc]);
      for (const [a, b] of [[cr + 1, cc], [cr - 1, cc], [cr, cc + 1], [cr, cc - 1]]) {
        if (a >= 0 && a < nr && b >= 0 && b < nc && flags[a][b] && !seen.has(`${a},${b}`)) { seen.add(`${a},${b}`); stack.push([a, b]); }
      }
    }
    const rs = cells.map((x) => x[0]), cs = cells.map((x) => x[1]);
    out.push([Math.min(...rs), Math.min(...cs), Math.max(...rs), Math.max(...cs), cells.length]);
  }
  return out.sort((a, b) => b[4] - a[4]);
}
const verdict = (s) => (s >= 90 ? "matches" : s >= 75 ? "close" : s >= 50 ? "partly" : "different");
function where(r0, c0, r1, c1, nr, nc) {
  const mr = nr > 1 ? (r0 + r1) / 2 / Math.max(1, nr - 1) : 0.5, mc = nc > 1 ? (c0 + c1) / 2 / Math.max(1, nc - 1) : 0.5;
  return `${mr < 0.34 ? "top" : mr > 0.66 ? "bottom" : "middle"} ${mc < 0.34 ? "left" : mc > 0.66 ? "right" : "centre"}`;
}

export function compare(A, B, { mode = "layout", width = 480, cols = 12, tolerance = 24, edgeThreshold = 40 } = {}) {
  const target = Math.min(width, A.width, B.width);
  const a = toWidth(A, target), b = toWidth(B, target);
  const w = target, h = Math.min(a.height, b.height);
  const ra = a.rows.slice(0, h), rb = b.rows.slice(0, h);
  const heightDelta = a.height ? ((b.height - a.height) / a.height) * 100 : 0;
  const toOrig = A.width / w;
  const ga = grayOf(ra);
  const dim = ga.map((row) => row.map((v) => { const d = 200 + Math.floor(v / 5); return [d, d, d]; }));
  const report = { mode, original: { width: A.width, height: A.height }, clone: { width: B.width, height: B.height }, compared_at: { width: w, height: h }, height_delta_pct: Math.round(heightDelta * 10) / 10 };
  const cell = Math.max(1, Math.floor(w / cols)), nRows = Math.ceil(h / cell);
  const flags = Array.from({ length: nRows }, () => new Array(cols).fill(false));
  let score;
  if (mode === "pixel") {
    let changed = 0;
    const px = ra.map((row, y) => row.map((pa, x) => { const pb = rb[y][x]; const hit = Math.max(...[0, 1, 2].map((i) => Math.abs(pa[i] - pb[i]))) > tolerance; if (hit) { changed++; dim[y][x] = [220, 30, 30]; } return hit ? 1 : 0; }));
    score = 100 * (1 - changed / (w * h || 1));
    report.changed_pixels = changed;
    for (let r = 0; r < nRows; r++) for (let c = 0; c < cols; c++) {
      let hits = 0, area = 0;
      for (let y = r * cell; y < Math.min(h, (r + 1) * cell); y++) for (let x = c * cell; x < Math.min(w, (c + 1) * cell); x++) { area++; hits += px[y][x]; }
      flags[r][c] = area > 0 && hits / area > 0.02;
    }
  } else {
    const ea = edges(ga, edgeThreshold), eb = edges(grayOf(rb), edgeThreshold);
    const sims = [];
    for (let r = 0; r < nRows; r++) for (let c = 0; c < cols; c++) {
      const y0 = r * cell, y1 = Math.min(h, (r + 1) * cell), x0 = c * cell, x1 = Math.min(w, (c + 1) * cell);
      const area = (y1 - y0) * (x1 - x0);
      if (area <= 0) continue;
      let sa = 0, sb = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sa += ea[y][x]; sb += eb[y][x]; }
      const da = sa / area, db = sb / area, top = Math.max(da, db);
      if (top < 0.01) continue; // empty in both
      const sim = 1 - Math.abs(da - db) / top;
      sims.push(sim);
      if (sim < 0.6) {
        flags[r][c] = true;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const g0 = dim[y][x][0]; dim[y][x] = [Math.min(255, g0 + 30), Math.floor(g0 / 3), Math.floor(g0 / 3)]; }
      }
    }
    score = sims.length ? (100 * sims.reduce((s, v) => s + v, 0)) / sims.length : 100;
  }
  report.score = Math.round(score * 10) / 10;
  report.verdict = verdict(score);
  report.regions = regionsOf(flags, nRows, cols).map(([r0, c0, r1, c1, n]) => {
    const x = Math.floor(c0 * cell * toOrig), y = Math.floor(r0 * cell * toOrig);
    return { x, y, w: Math.min(A.width - x, Math.floor((c1 - c0 + 1) * cell * toOrig)), h: Math.min(A.height - y, Math.floor((r1 - r0 + 1) * cell * toOrig)), cells: n, where: where(r0, c0, r1, c1, nRows, cols) };
  });
  return { report, dim };
}

if (process.argv[1]?.endsWith("imgdiff.mjs")) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const [orig, clone] = args.filter((a, i) => !a.startsWith("--") && !["--out", "--mode", "--width", "--cols"].includes(args[i - 1]));
  const { report, dim } = compare(readPng(orig), readPng(clone), { mode: opt("--mode", "layout"), width: Number(opt("--width", 480)), cols: Number(opt("--cols", 12)) });
  report.files = { original: orig, clone };
  const out = opt("--out");
  if (out) { writePng(out, report.compared_at.width, report.compared_at.height, dim); report.diff_image = out; }
  if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    const bar = Math.round((report.score / 100) * 24);
    console.log(`  ${orig} vs ${clone}\n  ${report.mode.toUpperCase().padEnd(6)} ${"#".repeat(bar)}${".".repeat(24 - bar)}  ${report.score.toFixed(1).padStart(5)}  ${report.verdict.toUpperCase()}`);
    if (Math.abs(report.height_delta_pct) >= 5) console.log(`  height: the clone is ${Math.abs(report.height_delta_pct).toFixed(0)}% ${report.height_delta_pct > 0 ? "taller" : "shorter"}`);
    if (report.regions.length) { console.log("  where they differ (original's pixels, biggest first):"); for (const g of report.regions.slice(0, 8)) console.log(`    ${g.where.padEnd(14)} x=${g.x} y=${g.y} w=${g.w} h=${g.h}`); }
    else console.log("  no differing regions");
    if (out) console.log(`  diff image: ${out}`);
  }
}
