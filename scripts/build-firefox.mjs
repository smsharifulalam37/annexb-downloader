// Builds the Firefox version of the extension into dist/extension-firefox.
//   node scripts/build-firefox.mjs
// Same code as the Chrome/Edge extension; only the manifest differs:
//   - background "scripts" instead of a service worker
//   - an add-on ID (gecko.id) instead of Chrome's "key"; the app's native-host manifest for
//     Firefox allows exactly this ID (dm_ipc::FIREFOX_EXTENSION_ID)
// To try it: about:debugging > This Firefox > Load Temporary Add-on > pick manifest.json.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "extension");
const out = join(root, "dist", "extension-firefox");
const GECKO_ID = "download-manager@app.dm.desktop";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ["background.js", "content.js", "popup.html", "popup.css", "popup.js", "icons"]) {
  cpSync(join(src, f), join(out, f), { recursive: true });
}

const m = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));
delete m.key;
delete m.minimum_chrome_version;
m.background = { scripts: ["background.js"], type: "module" };
m.browser_specific_settings = { gecko: { id: GECKO_ID, strict_min_version: "128.0" } };
writeFileSync(join(out, "manifest.json"), JSON.stringify(m, null, 2) + "\n");

// the native-host ID must match what the app registers
const ipc = readFileSync(join(root, "crates", "dm-ipc", "src", "lib.rs"), "utf8");
if (!ipc.includes(`"${GECKO_ID}"`)) {
  console.error(`dm-ipc's FIREFOX_EXTENSION_ID doesn't match ${GECKO_ID}`);
  process.exit(1);
}
console.log(`built ${out}`);
