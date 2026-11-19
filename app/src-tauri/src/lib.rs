//! The desktop app: Tauri commands over dm-core, engine events forwarded to the UI, the
//! browser pipe and catch prompts, and the tray icon.

mod browser;

use dm_core::probe::ProbeResult;
use dm_core::{AddRequest, Category, Download, Engine, EngineConfig, RequestHeaders, Segment};
use dm_ipc::CatchInfo;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::AtomicU64;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_opener::OpenerExt;

pub(crate) struct AppState {
    pub engine: Engine,
    pub default_dir: PathBuf,
    /// Downloads handed over by the browser, waiting for the user in a catch window.
    /// Holds cookies, so it stays in memory and is never sent to the UI.
    pub catches: Mutex<HashMap<u64, CatchInfo>>,
    pub next_catch: AtomicU64,
}

type Res<T> = Result<T, dm_core::Error>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadDetail {
    download: Download,
    segments: Vec<Segment>,
}

/// What a catch window may see: everything except the cookies.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CatchView {
    url: String,
    file_name: Option<String>,
    size: Option<i64>,
    mime: Option<String>,
    tab_url: Option<String>,
}

#[tauri::command]
async fn probe_url(state: State<'_, AppState>, url: String, headers: Option<RequestHeaders>) -> Res<ProbeResult> {
    state.engine.probe(url.trim(), &headers.unwrap_or_default()).await
}

#[tauri::command]
async fn add_download(state: State<'_, AppState>, req: AddRequest) -> Res<Download> {
    state.engine.add(req).await
}

// Async so it runs on the Tokio runtime: starting a download spawns a task.
#[tauri::command]
async fn start_downloads(state: State<'_, AppState>, ids: Vec<i64>) -> Res<()> {
    for id in ids {
        state.engine.start(id)?;
    }
    Ok(())
}

#[tauri::command]
async fn pause_downloads(state: State<'_, AppState>, ids: Vec<i64>) -> Res<()> {
    for id in ids {
        state.engine.pause(id).await?;
    }
    Ok(())
}

#[tauri::command]
async fn stop_all(state: State<'_, AppState>) -> Res<()> {
    state.engine.pause_all().await;
    Ok(())
}

#[tauri::command]
async fn delete_downloads(state: State<'_, AppState>, ids: Vec<i64>, delete_files: bool) -> Res<()> {
    for id in ids {
        state.engine.delete(id, delete_files).await?;
    }
    Ok(())
}

#[tauri::command]
async fn list_downloads(state: State<'_, AppState>) -> Res<Vec<Download>> {
    state.engine.downloads()
}

#[tauri::command]
async fn get_download(state: State<'_, AppState>, id: i64) -> Res<DownloadDetail> {
    Ok(DownloadDetail { download: state.engine.download(id)?, segments: state.engine.segments(id)? })
}

#[tauri::command]
async fn categories_list(state: State<'_, AppState>) -> Res<Vec<Category>> {
    state.engine.db().categories()
}

#[tauri::command]
fn default_dir(state: State<'_, AppState>) -> String {
    state.default_dir.to_string_lossy().into_owned()
}

#[tauri::command]
async fn open_file(app: tauri::AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let d = state.engine.download(id)?;
    let p = PathBuf::from(&d.save_dir).join(&d.file_name);
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(|e| dm_core::Error::Other(e.to_string()))
}

#[tauri::command]
async fn open_folder(app: tauri::AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let d = state.engine.download(id)?;
    let p = PathBuf::from(&d.save_dir).join(&d.file_name);
    let result = if p.exists() { app.opener().reveal_item_in_dir(&p) } else { app.opener().open_path(d.save_dir, None::<&str>) };
    result.map_err(|e| dm_core::Error::Other(e.to_string()))
}

// ---- catch windows (S03)

fn catch_of(state: &AppState, cid: u64) -> Res<CatchInfo> {
    state.catches.lock().unwrap().get(&cid).cloned().ok_or_else(|| dm_core::Error::Other("this download was already handled".into()))
}

#[tauri::command]
async fn get_catch(state: State<'_, AppState>, cid: u64) -> Res<CatchView> {
    let c = catch_of(&state, cid)?;
    Ok(CatchView { url: c.final_url.unwrap_or(c.url), file_name: c.file_name, size: c.size.filter(|s| *s >= 0), mime: c.mime, tab_url: c.tab_url })
}

#[tauri::command]
async fn probe_catch(state: State<'_, AppState>, cid: u64) -> Res<ProbeResult> {
    let c = catch_of(&state, cid)?;
    let url = c.final_url.clone().unwrap_or_else(|| c.url.clone());
    state.engine.probe(&url, &browser::headers_of(&c)).await
}

#[tauri::command]
async fn accept_catch(state: State<'_, AppState>, cid: u64, file_name: Option<String>, category_id: Option<i64>, start: bool) -> Res<Download> {
    let c = catch_of(&state, cid)?;
    let req = AddRequest {
        url: c.final_url.clone().unwrap_or_else(|| c.url.clone()),
        file_name,
        category_id,
        start,
        headers: browser::headers_of(&c),
        source: Some("browser".into()),
        ..Default::default()
    };
    let d = state.engine.add(req).await?;
    state.catches.lock().unwrap().remove(&cid);
    Ok(d)
}

#[tauri::command]
async fn cancel_catch(state: State<'_, AppState>, cid: u64) -> Res<()> {
    state.catches.lock().unwrap().remove(&cid);
    Ok(())
}

// ---- tray (S14)

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "add", "Add URL…", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause_all", "Pause all", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "Exit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &add, &pause, &PredefinedMenuItem::separator(app)?, &exit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("Download Manager")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => browser::show_main(app),
            "add" => {
                browser::show_main(app);
                let _ = app.emit_to("main", "ui-command", "add-url");
            }
            "pause_all" => {
                let engine = app.state::<AppState>().engine.clone();
                tauri::async_runtime::spawn(async move { engine.pause_all().await });
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                browser::show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        // Must be first: a second launch (e.g. from the Start menu) just shows this window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| browser::show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let default_dir = app.path().download_dir().unwrap_or_else(|_| data_dir.join("Downloads"));
            let engine = Engine::open(&data_dir.join("data.db"), default_dir.clone(), EngineConfig::default())?;

            // Forward engine events to every window.
            let handle = app.handle().clone();
            let mut rx = engine.subscribe();
            tauri::async_runtime::spawn(async move {
                use tokio::sync::broadcast::error::RecvError;
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = handle.emit("dm-event", ev);
                        }
                        Err(RecvError::Lagged(_)) => continue, // the next progress event catches up
                        Err(RecvError::Closed) => break,
                    }
                }
            });

            // Resume whatever was downloading when the app last closed or crashed.
            let recovered = engine.recover()?;
            let e2 = engine.clone();
            tauri::async_runtime::spawn(async move {
                for id in recovered {
                    let _ = e2.start(id);
                }
            });

            app.manage(AppState { engine, default_dir, catches: Mutex::new(HashMap::new()), next_catch: AtomicU64::new(1) });

            if let Err(e) = browser::register_native_host(&data_dir) {
                eprintln!("couldn't register the browser host: {e}");
            }
            browser::start_pipe_server(app.handle().clone());
            build_tray(app)?;

            // Started by the browser host: stay in the tray, only the catch window shows.
            if !std::env::args().any(|a| a == "--background") {
                browser::show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window keeps the app running in the tray, like most download managers.
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            probe_url,
            add_download,
            start_downloads,
            pause_downloads,
            stop_all,
            delete_downloads,
            list_downloads,
            get_download,
            categories_list,
            default_dir,
            open_file,
            open_folder,
            get_catch,
            probe_catch,
            accept_catch,
            cancel_catch
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| match event {
        // Hidden main window + closed catch windows must not quit the app; only "Exit" does.
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        RunEvent::Exit => {
            // Save every download's progress; resume them next launch.
            let engine = app.state::<AppState>().engine.clone();
            tauri::async_runtime::block_on(async move { engine.shutdown().await });
        }
        _ => {}
    });
}
