// Builds the Chrome Web Store package into dist/extension-chrome-store.zip.
//   node scripts/build-chrome-store.mjs
// Same code as the unpacked extension; only the manifest differs:
//   - no "key": the Web Store refuses manifests that carry one and gives the extension its
//     own ID. Add that ID to dm_ipc::ALLOWED_EXTENSION_IDS, or the store-installed extension
//     can't reach the app.
// The zip works for every Chromium browser that installs from the Chrome Web Store
// (Chrome, Edge, Brave, Vivaldi, Opera with its "Install Chrome Extensions" add-on).

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "extension");
const out = join(root, "dist", "extension-chrome-store");
const zip = join(root, "dist", "extension-chrome-store.zip");

rmSync(out, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(out, { recursive: true });
for (const f of ["background.js", "content.js", "popup.html", "popup.css", "popup.js", "icons"]) {
  cpSync(join(src, f), join(out, f), { recursive: true });
}

const m = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));
delete m.key;
writeFileSync(join(out, "manifest.json"), JSON.stringify(m, null, 2) + "\n");

// manifest.json must sit at the top of the zip, not inside a folder, and entry names need
// forward slashes (Windows PowerShell's Compress-Archive writes "icons\16.png", which the
// Web Store can't find).
const ps = `
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$src = '${out}'
$z = [System.IO.Compression.ZipFile]::Open('${zip}', 'Create')
try {
  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
    $name = $_.FullName.Substring($src.Length + 1).Replace('\\', '/')
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, $_.FullName, $name, 'Optimal')
  }
} finally { $z.Dispose() }
`;
execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { stdio: "inherit" });
if (!existsSync(zip)) {
  console.error("zip was not created");
  process.exit(1);
}

const ipc = readFileSync(join(root, "crates", "dm-ipc", "src", "lib.rs"), "utf8");
const ids = (ipc.match(/ALLOWED_EXTENSION_IDS[^=]*=\s*&\[([^\]]*)\]/)?.[1] ?? "").match(/[a-p]{32}/g) ?? [];
console.log(`built ${zip} (version ${m.version})`);
if (ids.length < 2) {
  console.log("Note: the app still allows only the development extension ID. After the first upload,");
  console.log("add the Web Store's ID to ALLOWED_EXTENSION_IDS in crates/dm-ipc/src/lib.rs and rebuild the app.");
}
