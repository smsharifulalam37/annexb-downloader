#!/usr/bin/env node
// Store listing linter (Node port of replica-launch's listing.py, plus the two stores this
// app actually ships to). Exit 1 on any error, 0 with only warnings.
//   node scripts/tools/listing.mjs replica/launch/listing.json
// Store limits change: check them again in each store's dashboard when uploading.
import { readFileSync } from "node:fs";

const LIMITS = {
  microsoft_store: { name: 50, short_description: 270, description: 10000, whats_new: 1500 },
  chrome_web_store: { name: 75, summary: 132, description: 16000 },
  app_store: { name: 30, subtitle: 30, promotional_text: 170, description: 4000, keywords: 100, whats_new: 4000 },
  google_play: { title: 30, short_description: 80, full_description: 4000 },
};
const REQUIRED = new Set(["name", "title", "description", "full_description"]);
const SHORT = new Set(["name", "subtitle", "title", "short_description", "summary"]);
const CLAIMS = /(#\s?1\b|\bnumber one\b|\bno\.? ?1\b|\bbest\b|\btop[- ]rated\b|\b(app|game) of the year\b|\bfree\b|\bdiscount\b|\bsale\b|\b\d+% off\b|\bnew!?$)/i;
const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
const length = (t) => [...seg.segment((t ?? "").normalize("NFC"))].length;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const file = process.argv[2];
if (!file) { console.error("usage: listing.mjs listing.json"); process.exit(2); }
const listing = JSON.parse(readFileSync(file, "utf8"));
const avoid = (listing.avoid ?? []).map((a) => a.trim()).filter(Boolean);
const issues = [];
const add = (level, store, field, msg) => issues.push({ level, store, field, msg });

let found = false;
for (const [store, limits] of Object.entries(LIMITS)) {
  const data = listing[store];
  if (!data) continue;
  found = true;
  console.log(store);
  for (const [field, limit] of Object.entries(limits)) {
    const value = data[field] ?? "";
    const n = length(value);
    console.log(`  ${field.padEnd(18)} ${String(n).padStart(5)} / ${String(limit).padEnd(5)} ${n > limit ? "OVER" : n ? "ok" : "--"}`);
    if (!value) { add(REQUIRED.has(field) ? "error" : "warn", store, field, "empty"); continue; }
    if (n > limit) add("error", store, field, `${n} characters, limit is ${limit}`);
    for (const name of avoid) {
      if (new RegExp(`(?<!\\w)${escape(name)}(?!\\w)`, "i").test(value)) add("error", store, field, `mentions '${name}'`);
    }
    if (SHORT.has(field)) {
      const m = value.match(CLAIMS);
      if (m) add("warn", store, field, `'${m[0].trim()}' reads as a ranking or price claim`);
      if (/\p{Extended_Pictographic}/u.test(value)) add("warn", store, field, "emoji in a short field");
      const caps = value.match(/\b[A-Z]{4,}\b/g);
      if (caps) add("warn", store, field, `all-caps: ${caps.join(", ")}`);
    }
  }
}
if (!found) add("error", "-", "-", "no store section found");
console.log();
for (const i of issues) console.log(`${i.level.toUpperCase().padEnd(5)} ${i.store}.${i.field}: ${i.msg}`);
const errors = issues.filter((i) => i.level === "error").length;
console.log(`${errors} errors, ${issues.length - errors} warnings`);
process.exit(errors ? 1 : 0);
