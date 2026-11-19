// Node port of replica-entrepreneur's reviews.py (no Python on this PC). Same rules: rows
// without a link or text are dropped; a 1-star review weighs 1.0, 5-star 0.2, unrated 0.6;
// reviews older than --months (18) count half; themes with < 3 reviews or one source are
// "thin"; every quote printed is a substring of a row you supplied, with its link.
//   node scripts/tools/reviews.mjs replica/reviews.csv --themes replica/themes.json --out replica/feedback.md

import { readFileSync, writeFileSync } from "node:fs";

function parseCsv(text) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(f); f = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const SENTENCE = /(?<=[.!?])\s+|\n+/;
const parseDate = (t) => { const m = (t || "").trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +(m[3] ?? 1))) : null; };
const parseRating = (t) => { const m = (t || "").trim().match(/^\s*(\d+(?:\.\d+)?)/); if (!m) return null; const v = parseFloat(m[1]); return v < 1 || v > 5 ? null : v; };
const host = (u) => (u.match(/^https?:\/\/(?:www\.)?([^/]+)/) || [])[1] ?? "unknown";

export function loadThemes(path) {
  const d = JSON.parse(readFileSync(path, "utf8"));
  const rx = (p) => new RegExp(p, "i");
  return {
    themes: (d.themes ?? []).map((t) => ({ id: t.id, label: t.label ?? t.id, kind: t.kind ?? "complaint", patterns: (t.patterns ?? []).map(rx) })),
    requests: (d.request_patterns ?? []).map(rx),
  };
}

export function loadReviews(path) {
  const [head, ...body] = parseCsv(readFileSync(path, "utf8").replace(/^﻿/, ""));
  const cols = head.map((c) => c.trim().toLowerCase());
  for (const need of ["url", "text"]) if (!cols.includes(need)) throw new Error(`${path} has no '${need}' column`);
  const kept = [], seen = new Set();
  let dropped = 0, dupes = 0;
  body.forEach((cells, i) => {
    const row = {};
    cols.forEach((c, j) => (row[c] = (cells[j] ?? "").trim()));
    if (!row.url || !row.text || !/^https?:\/\//.test(row.url)) { dropped++; return; }
    const key = row.text.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").trim();
    if (seen.has(key)) { dupes++; return; }
    seen.add(key);
    kept.push({ line: i + 2, source: row.source || host(row.url), url: row.url, date: parseDate(row.date), rating: parseRating(row.rating), text: row.text });
  });
  return { kept, dropped, dupes };
}

function weight(rv, today, months) {
  let w = rv.rating == null ? 0.6 : (6 - rv.rating) / 5;
  if (rv.date && (today - rv.date) / 86400000 > months * 30.4) w *= 0.5;
  return w;
}

function snippet(text, pattern, limit = 220) {
  for (const sent of text.split(SENTENCE)) {
    if (pattern.test(sent)) {
      let s = sent.trim();
      if (s.length > limit) {
        const m = s.search(pattern);
        const start = Math.max(0, m - Math.floor(limit / 2));
        s = (start > 0 ? "..." : "") + s.slice(start, start + limit).trim() + "...";
      }
      return s;
    }
  }
  const s = text.trim();
  return s.length <= limit ? s : s.slice(0, limit).trimEnd() + "...";
}

export function analyse(reviews, themes, requestPatterns, today = new Date(), months = 18) {
  const res = Object.fromEntries(themes.map((t) => [t.id, { ...t, reviews: [], score: 0 }]));
  const requests = [], unthemed = [];
  for (const rv of reviews) {
    const w = weight(rv, today, months);
    let matched = false;
    for (const t of themes) {
      const hit = t.patterns.find((p) => p.test(rv.text));
      if (!hit) continue;
      matched = true;
      res[t.id].score += w;
      res[t.id].reviews.push({ rv, quote: snippet(rv.text, hit) });
    }
    const req = requestPatterns.find((p) => p.test(rv.text));
    if (req) requests.push({ quote: snippet(rv.text, req), url: rv.url, source: rv.source, rating: rv.rating });
    if (!matched && rv.rating != null && rv.rating <= 2) unthemed.push(rv);
  }
  const total = reviews.length || 1;
  const ranked = Object.values(res).filter((r) => r.reviews.length).map((r) => {
    const items = r.reviews;
    const rated = items.map((x) => x.rv.rating).filter((v) => v != null);
    const sources = [...new Set(items.map((x) => x.rv.source))].sort();
    items.sort((a, b) => (a.rv.rating ?? 3) - (b.rv.rating ?? 3) || a.quote.length - b.quote.length);
    return {
      id: r.id, label: r.label, kind: r.kind, score: Math.round(r.score * 100) / 100, count: items.length,
      share_pct: Math.round((1000 * items.length) / total) / 10,
      avg_rating: rated.length ? Math.round((100 * rated.reduce((a, b) => a + b, 0)) / rated.length) / 100 : null,
      sources, thin: items.length < 3 || sources.length < 2,
      quotes: items.slice(0, 3).map((x) => ({ quote: x.quote, url: x.rv.url, source: x.rv.source, rating: x.rv.rating })),
    };
  }).sort((a, b) => b.score - a.score || b.count - a.count || a.id.localeCompare(b.id));
  return {
    reviews: reviews.length, sources: [...new Set(reviews.map((r) => r.source))].sort(),
    rated: reviews.filter((r) => r.rating != null).length, themes: ranked, requests,
    unthemed_negative: unthemed.map((r) => ({ url: r.url, source: r.source, rating: r.rating, text: r.text.slice(0, 220) })),
  };
}

const stars = (r) => (r == null ? "-" : `${r}*`);

export function render(r, dropped = 0, dupes = 0) {
  const out = ["# What users of the original hate and want", "",
    `${r.reviews} reviews from ${r.sources.length} sources (${r.sources.join(", ") || "none"}). ${r.rated} had star ratings.`];
  if (dropped) out.push(`${dropped} rows dropped: no link or no text. Nothing is counted without its source.`);
  if (dupes) out.push(`${dupes} duplicate reviews removed.`);
  if (r.reviews < 30) out.push("", "Small sample. Under 30 reviews supports a direction, not a ranking. Collect more before you bet the roadmap on it.");
  for (const [kind, title] of [["complaint", "What they hate"], ["request", "What they ask for"]]) {
    const rows = r.themes.filter((t) => t.kind === kind);
    out.push("", `## ${title}`, "");
    if (!rows.length) { out.push("Nothing matched. Read the reviews by hand."); continue; }
    out.push("| rank | theme | score | reviews | share | avg stars | sources |", "| --- | --- | --- | --- | --- | --- | --- |");
    rows.forEach((t, i) => out.push(`| ${i + 1} | ${t.label}${t.thin ? " (thin)" : ""} | ${t.score.toFixed(1)} | ${t.count} | ${Math.round(t.share_pct)}% | ${t.avg_rating == null ? "-" : t.avg_rating.toFixed(1)} | ${t.sources.length} |`));
    for (const t of rows.slice(0, 6)) {
      out.push("", `**${t.label}**`);
      for (const q of t.quotes) out.push(`- "${q.quote}" (${q.source}, ${stars(q.rating)}) ${q.url}`);
    }
  }
  if (r.requests.length) {
    out.push("", "## Asked for in their own words", "");
    for (const q of r.requests.slice(0, 25)) out.push(`- "${q.quote}" (${q.source}, ${stars(q.rating)}) ${q.url}`);
  }
  if (r.unthemed_negative.length) {
    out.push("", "## Read these by hand", "", "Low ratings that matched no theme. Either noise, or a theme themes.json does not have yet. Often the most useful part.", "");
    for (const x of r.unthemed_negative.slice(0, 15)) out.push(`- (${x.source}, ${stars(x.rating)}) ${x.url}: "${x.text}"`);
  }
  return out.join("\n") + "\n";
}

if (process.argv[1]?.endsWith("reviews.mjs")) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const file = args.find((a, i) => !a.startsWith("--") && !["--themes", "--out", "--months", "--today"].includes(args[i - 1]));
  const { themes, requests } = loadThemes(opt("--themes", new URL("../../replica/themes.json", import.meta.url)));
  const { kept, dropped, dupes } = loadReviews(file);
  const today = opt("--today") ? parseDate(opt("--today")) : new Date();
  const result = analyse(kept, themes, requests, today, Number(opt("--months", 18)));
  const text = render(result, dropped, dupes);
  if (opt("--out")) { writeFileSync(opt("--out"), text); console.log(`wrote ${opt("--out")}`); } else process.stdout.write(text);
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
}
