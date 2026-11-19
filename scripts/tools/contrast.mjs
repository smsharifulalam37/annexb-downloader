// Node port of replica-design's contrast.py (no Python on this PC): WCAG 2.2 contrast for
// every pair listed in a tokens file. Normal text needs 4.5, "large" 3, "ui" parts 3.
// Exits 1 on any AA failure.
//   node scripts/tools/contrast.mjs replica/design/tokens.json [replica/design/tokens-dark.json ...]

import { readFileSync } from "node:fs";

const lum = (hex) => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const ch = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
};
export const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const NEED = { normal: 4.5, large: 3, ui: 3 };

let failures = 0;
for (const file of process.argv.slice(2)) {
  const t = JSON.parse(readFileSync(file, "utf8"));
  console.log(`== ${file}`);
  for (const [fg, bg, kind = "normal"] of t.pairs ?? []) {
    const r = ratio(t.color[fg], t.color[bg]);
    const ok = r >= NEED[kind];
    if (!ok) failures++;
    console.log(`${ok ? "pass" : "FAIL"} ${r.toFixed(2).padStart(6)}  need ${NEED[kind]}  ${fg} on ${bg} (${t.color[fg]} on ${t.color[bg]})`);
  }
}
console.log(`AA failures: ${failures}`);
process.exit(failures ? 1 : 0);
