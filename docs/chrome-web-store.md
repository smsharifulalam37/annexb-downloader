# Publishing the extension on the Chrome Web Store

One listing on the Chrome Web Store serves Chrome, Edge, Brave, Vivaldi and Opera (Opera
needs its "Install Chrome Extensions" add-on). Firefox needs a separate listing on
addons.mozilla.org, built with `node scripts/build-firefox.mjs`.

## Steps

1. **Build the package:** `node scripts/build-chrome-store.mjs` writes
   `dist/extension-chrome-store.zip` (the manifest without its development `key`).
2. **Developer account:** register at https://chrome.google.com/webstore/devconsole
   (one-time USD 5 fee).
3. **Upload** the zip as a new item. Fill in the listing, privacy and permission tabs from
   the text below. Add at least one 1280x800 screenshot and the 128x128 icon
   (`extension/icons/128.png`).
4. **Privacy policy:** the store needs a public link. `website/privacy.html` must have its
   [bracketed] placeholders filled in and be hosted somewhere public first.
5. **Before submitting for review:** copy the item ID the dashboard shows (32 letters a-p),
   add it to `ALLOWED_EXTENSION_IDS` in `crates/dm-ipc/src/lib.rs`, rebuild the app
   installer (`cd app && npm run package`) and release that installer. Without this step
   the store-installed extension can't talk to the app.
6. Optional: in the dashboard, Package > View public key. Putting that key in
   `extension/manifest.json` makes the unpacked development extension use the store ID
   too, so one ID covers both.

## Listing text

**Name:** Annexb Downloader for Chrome and Edge

**Summary (132 characters max):**
Sends your downloads to Annexb Downloader on your PC: faster over several connections, and safe to pause, close or lose Wi-Fi.

**Description:**

> Annexb Downloader for your browser hands downloads to the Annexb Downloader app on your
> Windows PC.
>
> **Requires the Annexb Downloader desktop app.** The extension does nothing on its own;
> install the app first: [LINK TO DOWNLOAD PAGE]
>
> What it does:
> - Click a download as usual. File types you chose in the app go to the app instead of
>   the browser, which downloads them over several connections and keeps the progress if
>   you close the browser, lose Wi-Fi or restart the PC.
> - If the app is closed or you decline, the browser carries on with the download, so
>   nothing is lost.
> - Ctrl+click a link to always send it to the app; Alt+click to leave it to the browser.
> - Right-click a link: "Download with Annexb Downloader". Select text: "Download all links
>   in the selection".
> - Turn it off for a site, or entirely, from the toolbar button.
>
> The extension sends nothing to the internet. It talks only to the app on your own PC.

**Category:** Productivity (or Tools)

## Single purpose

> Send the user's browser downloads to the Annexb Downloader desktop app on the same PC.

## Permission justifications

| Permission | Justification |
| --- | --- |
| `downloads` | To notice a download when it starts, pause it while the desktop app decides, and cancel it once the app takes it over, or resume it if the app declines. |
| `cookies` | To pass the download site's cookies to the desktop app, so downloads from sites the user is signed in to work. Only the cookies of that download's site are read, only when a download is handed over, and only sent to the app on the same PC. |
| `nativeMessaging` | To talk to the Annexb Downloader desktop app on the user's PC. |
| `contextMenus` | For the right-click items "Download with Annexb Downloader" and "Download all links in the selection". |
| `storage` | To keep the user's settings: on/off switch, sites where it is off, and the file types to hand over. |
| `scripting` | When the user picks "Download all links in the selection", to read the links inside the selected text on that page. It runs only after that click. |
| Host permission `<all_urls>` | Downloads can come from any site, so the extension needs the cookies of whichever site a download is on, and a small content script on every page that notes whether Ctrl or Alt was held when a link was clicked. |
| Content script on all pages | The content script only records whether Ctrl or Alt was held when the user clicks a link. It reads nothing else from the page and sends nothing anywhere. |

**Remote code:** No, the extension uses no remote code.

## Data use (Privacy practices tab)

- Data collected: **Website content** is not collected. Check **Authentication
  information** (cookies are passed to the desktop app) and **Web history** (the download
  link and the page it came from are passed to the app), and state that they are used only
  for the extension's single purpose and stay on the user's device.
- Certify: data is not sold, not used for unrelated purposes, not used for credit or
  lending.
