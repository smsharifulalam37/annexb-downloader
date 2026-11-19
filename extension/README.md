# Browser extension (Chrome, Edge)

Hands downloads to the desktop app. Plain Manifest V3 JavaScript, no build step.

## Try it

1. Run the app once (it registers its native host for Chrome and Edge).
2. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**,
   choose **Load unpacked** and pick this `extension` folder.
3. Its ID is always `phmmcfldpfikmoefibaafjbldaefclme` (from the `key` in
   `manifest.json`), which is what the native host allows.
4. Click any download link. The app's "New download" window appears; press Start.

## How it works

- `downloads.onCreated` -> if the file type is on the app's list and the site isn't
  switched off, the browser download is **paused**, the app is asked, and the download is
  cancelled only if the app accepts. Otherwise it resumes, so nothing is lost when the app
  is missing or busy.
- Cookies for the download's URL go to the app with the request and are kept in memory
  only. Batch links get cookies only when every link is on one site.
- Right-click a link: **Download with Annexb Downloader**. Select text with links:
  **Download all links in the selection**.
- The popup shows whether the app is running (without starting it), a master switch and a
  per-site switch.

## Test

`node scripts/e2e-browser.mjs` runs the whole hand-off in Edge with a throwaway profile.

## Ctrl and Alt

- **Ctrl+click** a link: always hand it to the app, even a file type that isn't on the list
  or a site you switched off.
- **Alt+click** a link: leave it to the browser (Chrome and Edge download it directly).

A small content script (`content.js`) only notes which key was held on a link click.

## Firefox

```
node scripts/build-firefox.mjs
```

builds `dist/extension-firefox`. In Firefox: `about:debugging` > This Firefox > Load
Temporary Add-on > pick its `manifest.json`. The app registers its native host for Firefox
too (add-on ID `download-manager@app.dm.desktop`). Not tested yet: Firefox isn't installed
on the development PC.
