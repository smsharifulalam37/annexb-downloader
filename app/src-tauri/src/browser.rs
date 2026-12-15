//! The browser side: the named-pipe server dm-host talks to, the catch prompt windows
//! (S03), and registering dm-host with Chrome and Edge.

use crate::AppState;
use dm_core::{AddRequest, RequestHeaders};
use dm_ipc::{CatchInfo, Envelope, Request, Response};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub fn headers_of(c: &CatchInfo) -> RequestHeaders {
    RequestHeaders { referrer: c.referrer.clone(), user_agent: c.user_agent.clone(), cookies: c.cookies.clone(), ..Default::default() }
}

/// Run the pipe server for the life of the app.
pub fn start_pipe_server(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let name = dm_ipc::pipe_name();
        let handler_app = app.clone();
        let result = dm_ipc::serve(&name, move |req: Envelope<Request>| {
            let app = handler_app.clone();
            async move { handle(&app, req.body).await }
        })
        .await;
        if let Err(e) = result {
            // Another copy owns the pipe. Single-instance should prevent this; log and carry on.
            eprintln!("browser pipe unavailable: {e}");
        }
    });
}

async fn handle(app: &AppHandle, req: Request) -> Response {
    let state = app.state::<AppState>();
    match req {
        Request::Hello { .. } => {
            let catch_extensions = state
                .engine
                .db()
                .categories()
                .map(|cs| cs.into_iter().filter(|c| c.name != "General").flat_map(|c| c.extensions).collect())
                .unwrap_or_default();
            Response::Hello { app_version: env!("CARGO_PKG_VERSION").into(), enabled: true, catch_extensions }
        }
        Request::Ping => Response::Pong { running: true },
        Request::Catch(info) => {
            if !state.engine.settings().show_catch_prompt {
                // Options: don't ask, just download.
                let engine = state.engine.clone();
                let req = AddRequest {
                    url: info.final_url.clone().unwrap_or_else(|| info.url.clone()),
                    file_name: info.file_name.clone(),
                    start: true,
                    headers: headers_of(&info),
                    source: Some("browser".into()),
                    ..Default::default()
                };
                tauri::async_runtime::spawn(async move {
                    let _ = engine.add(req).await;
                });
                return Response::Accepted;
            }
            if url::Url::parse(&info.url).map(|u| !matches!(u.scheme(), "http" | "https")).unwrap_or(true) {
                return Response::Declined { reason: "only http and https links".into() };
            }
            let cid = state.next_catch.fetch_add(1, Ordering::Relaxed);
            state.catches.lock().unwrap().insert(cid, info);
            match open_catch_window(app, cid) {
                Ok(()) => Response::Accepted,
                Err(e) => {
                    state.catches.lock().unwrap().remove(&cid);
                    Response::Error { message: format!("couldn't open the prompt: {e}") }
                }
            }
        }
        Request::CatchLinks { urls, referrer, user_agent, cookies } => {
            if urls.is_empty() {
                return Response::Declined { reason: "no links".into() };
            }
            let engine = state.engine.clone();
            let headers = RequestHeaders { referrer, user_agent, cookies, ..Default::default() };
            show_main(app);
            tauri::async_runtime::spawn(async move {
                for url in urls.into_iter().take(500) {
                    let _ = engine
                        .add(AddRequest { url, start: false, headers: headers.clone(), source: Some("batch".into()), ..Default::default() })
                        .await;
                }
            });
            Response::Accepted
        }
    }
}

pub fn open_catch_window(app: &AppHandle, cid: u64) -> tauri::Result<()> {
    let w = WebviewWindowBuilder::new(app, format!("catch-{cid}"), WebviewUrl::App("index.html".into()))
        .title("New download")
        .inner_size(560.0, 372.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true) // appears over the browser where the click happened
        .center()
        .focused(true)
        .build()?;
    let _ = w.set_focus();
    Ok(())
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// ---------------------------------------------------------------- registration

/// Point Chrome, Edge, Chromium, Brave and Vivaldi at dm-host.exe (next to this exe), for this Windows user only.
/// Runs at every start, so moving the app folder fixes itself. Returns false when there is
/// no dm-host.exe next to the app (e.g. `tauri dev`).
#[cfg(windows)]
pub fn register_native_host(data_dir: &Path) -> std::io::Result<bool> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

    let exe = std::env::current_exe()?;
    let host: PathBuf = exe.with_file_name("dm-host.exe");
    if !host.exists() {
        return Ok(false);
    }
    std::fs::create_dir_all(data_dir)?;
    let manifest_path = data_dir.join("native-host.json");
    let manifest = serde_json::json!({
        "name": dm_ipc::HOST_NAME,
        "description": "Hands browser downloads to the download manager",
        "path": host,
        "type": "stdio",
        "allowed_origins": dm_ipc::ALLOWED_EXTENSION_IDS.iter().map(|id| format!("chrome-extension://{id}/")).collect::<Vec<_>>(),
    });
    std::fs::write(&manifest_path, serde_json::to_vec_pretty(&manifest)?)?;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for browser in [r"Software\Google\Chrome", r"Software\Microsoft\Edge", r"Software\Chromium", r"Software\BraveSoftware\Brave-Browser", r"Software\Vivaldi"] {
        let (key, _) = hkcu.create_subkey(format!(r"{browser}\NativeMessagingHosts\{}", dm_ipc::HOST_NAME))?;
        key.set_value("", &manifest_path.to_string_lossy().as_ref())?;
    }

    // Firefox: its own manifest format (add-on ids, not origins) and registry key.
    let ff_path = data_dir.join("native-host-firefox.json");
    let ff = serde_json::json!({
        "name": dm_ipc::HOST_NAME,
        "description": "Hands browser downloads to the download manager",
        "path": host,
        "type": "stdio",
        "allowed_extensions": [dm_ipc::FIREFOX_EXTENSION_ID],
    });
    std::fs::write(&ff_path, serde_json::to_vec_pretty(&ff)?)?;
    let (key, _) = hkcu.create_subkey(format!(r"Software\Mozilla\NativeMessagingHosts\{}", dm_ipc::HOST_NAME))?;
    key.set_value("", &ff_path.to_string_lossy().as_ref())?;
    Ok(true)
}

/// S04: one download's progress window. Shows the existing one if it's already open.
pub fn open_progress_window(app: &AppHandle, id: i64) -> tauri::Result<()> {
    let label = format!("progress-{id}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Download progress")
        .inner_size(520.0, 330.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .focused(true)
        .build()?;
    Ok(())
}

/// S05: a small always-on-top window when a download finishes.
pub fn open_done_window(app: &AppHandle, id: i64) -> tauri::Result<()> {
    let label = format!("done-{id}");
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Download complete")
        .inner_size(460.0, 236.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .center()
        .focused(true)
        .build()?;
    Ok(())
}

#[cfg(not(windows))]
pub fn register_native_host(_data_dir: &Path) -> std::io::Result<bool> {
    Ok(false)
}
