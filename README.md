# Annexb Downloader

A download manager for Windows that makes big downloads finish. It splits each file across
several connections, keeps its progress through crashes and restarts, and takes over
downloads from your browser.

Built with [Tauri](https://tauri.app) and Rust, with a React + TypeScript interface.

## Features

- **Multi-connection downloads.** A file that the server lets you resume is split into
  parts, each over its own connection. When a connection finishes, it takes half of the
  biggest part left, so every connection stays busy until the end.
- **Crash-safe resume.** Progress is saved to SQLite only after the data is on disk. After
  a crash or a reboot, every part resumes from where it stopped.
- **Retries by itself** when the network drops, and starts over if the file on the server
  changed.
- **Browser capture** for Chrome and Edge (Firefox build included): file types you choose
  go to the app, and the browser keeps the download if the app is closed or declines it.
  Ctrl+click forces the app, Alt+click leaves it to the browser.
- **Right-click menu:** download one link, or every link in a selection.
- **Categories** that sort files into folders by type.
- **Queues and scheduler,** speed limits, per-server connection limits, site logins and a
  manual proxy.
- **Safe file names:** names from the server or the link are made valid for Windows,
  never overwrite an existing file, and get the right extension from the file's type.

## Project layout

| Folder | What it is |
| --- | --- |
| `crates/dm-core` | The download engine, database, and a `dm` command-line tool |
| `crates/dm-ipc` | The native-messaging host that connects the browser extension to the app |
| `app` | The desktop app (Tauri), its interface in `app/src` and Rust side in `app/src-tauri` |
| `extension` | The browser extension (Manifest V3, no build step); see its [README](extension/README.md) |
| `website` | The landing page |
| `scripts` | End-to-end, crash and smoke tests, and the Firefox extension build |

## Build

You need [Rust](https://rustup.rs) (stable, MSVC), the Visual Studio C++ Build Tools, and
[Node.js](https://nodejs.org) LTS.

Run the app in development mode:

```
cd app
npm ci
npm run tauri dev
```

Build the Windows installer (written to `target/release/bundle/nsis/`):

```
cd app
npm run package
```

## Test

```
cargo test -p dm-core -p dm-ipc
```

The engine tests download real files from a small local test server (`dm-testserver`),
including interrupted, resumed, renamed and redirected downloads.

## License

[MIT](LICENSE)
