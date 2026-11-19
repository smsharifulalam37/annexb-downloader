//! The desktop app: Tauri commands over dm-core, and engine events forwarded to the UI.

use dm_core::probe::ProbeResult;
use dm_core::{AddRequest, Category, Download, Engine, EngineConfig, RequestHeaders, Segment};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_opener::OpenerExt;

struct AppState {
    engine: Engine,
    default_dir: PathBuf,
}

type Res<T> = Result<T, dm_core::Error>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadDetail {
    download: Download,
    segments: Vec<Segment>,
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

fn finished_path(state: &AppState, id: i64) -> Res<PathBuf> {
    let d = state.engine.download(id)?;
    Ok(PathBuf::from(&d.save_dir).join(&d.file_name))
}

#[tauri::command]
async fn open_file(app: tauri::AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let p = finished_path(&state, id)?;
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(|e| dm_core::Error::Other(e.to_string()))
}

#[tauri::command]
async fn open_folder(app: tauri::AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let d = state.engine.download(id)?;
    let p = PathBuf::from(&d.save_dir).join(&d.file_name);
    let result = if p.exists() { app.opener().reveal_item_in_dir(&p) } else { app.opener().open_path(d.save_dir, None::<&str>) };
    result.map_err(|e| dm_core::Error::Other(e.to_string()))
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let default_dir = app.path().download_dir().unwrap_or_else(|_| data_dir.join("Downloads"));
            let engine = Engine::open(&data_dir.join("data.db"), default_dir.clone(), EngineConfig::default())?;

            // Forward engine events to the UI.
            let handle = app.handle().clone();
            let mut rx = engine.subscribe();
            tauri::async_runtime::spawn(async move {
                use tokio::sync::broadcast::error::RecvError;
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = handle.emit("dm-event", ev);
                        }
                        Err(RecvError::Lagged(_)) => continue, // UI was busy; the next progress event catches up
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

            app.manage(AppState { engine, default_dir });
            Ok(())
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
            open_folder
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            // Save every download's progress before the process ends; resume them next launch.
            let engine = app.state::<AppState>().engine.clone();
            tauri::async_runtime::block_on(async move { engine.shutdown().await });
        }
    });
}
