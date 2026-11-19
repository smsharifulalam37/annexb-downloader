//! The desktop app: Tauri commands over dm-core, engine events forwarded to the UI, the
//! browser pipe and catch prompts, the tray, and Windows integration.

mod browser;
mod system;

use dm_core::probe::ProbeResult;
use dm_core::*;
use dm_ipc::CatchInfo;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_opener::OpenerExt;

pub(crate) struct AppState {
    pub engine: Engine,
    pub default_dir: PathBuf,
    /// Downloads handed over by the browser or the clipboard, waiting in a catch window.
    /// Holds cookies, so it stays in memory and is never sent to the UI.
    pub catches: Mutex<HashMap<u64, CatchInfo>>,
    pub next_catch: AtomicU64,
    keep_awake: system::KeepAwake,
    speed_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    /// Set while the app is quitting, so closing windows doesn't hide-to-tray.
    quitting: AtomicBool,
}

type Res<T> = std::result::Result<T, dm_core::Error>;

fn other(e: impl std::fmt::Display) -> dm_core::Error {
    dm_core::Error::Other(e.to_string())
}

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
    source: String,
}

// ---------------------------------------------------------------- downloads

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
async fn refresh_url(state: State<'_, AppState>, id: i64, url: String) -> Res<Download> {
    state.engine.refresh_url(id, &url).await
}

#[tauri::command]
async fn set_speed_limit(state: State<'_, AppState>, id: i64, kbps: Option<u64>) -> Res<()> {
    state.engine.set_speed_limit(id, kbps)
}

#[tauri::command]
async fn categories_list(state: State<'_, AppState>) -> Res<Vec<Category>> {
    state.engine.db().categories()
}

#[tauri::command]
async fn category_update(state: State<'_, AppState>, id: i64, save_dir: Option<String>, extensions: Vec<String>) -> Res<Vec<Category>> {
    state.engine.db().update_category(id, save_dir.as_deref(), &extensions)?;
    state.engine.db().categories()
}

#[tauri::command]
fn default_dir(state: State<'_, AppState>) -> String {
    let s = state.engine.settings();
    s.default_dir.filter(|d| !d.trim().is_empty()).unwrap_or_else(|| state.default_dir.to_string_lossy().into_owned())
}

#[tauri::command]
async fn open_file(app: AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let d = state.engine.download(id)?;
    let p = PathBuf::from(&d.save_dir).join(&d.file_name);
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(other)
}

#[tauri::command]
async fn open_folder(app: AppHandle, state: State<'_, AppState>, id: i64) -> Res<()> {
    let d = state.engine.download(id)?;
    let p = PathBuf::from(&d.save_dir).join(&d.file_name);
    let result = if p.exists() { app.opener().reveal_item_in_dir(&p) } else { app.opener().open_path(d.save_dir, None::<&str>) };
    result.map_err(other)
}

// ---------------------------------------------------------------- settings (S07)

#[tauri::command]
async fn settings_get(state: State<'_, AppState>) -> Res<Settings> {
    Ok(state.engine.settings())
}

#[tauri::command]
async fn settings_set(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Res<Settings> {
    let before = state.engine.settings();
    let s = state.engine.set_settings(settings)?;
    if s.start_with_windows != before.start_with_windows {
        system::set_start_with_windows(s.start_with_windows).map_err(|e| other(format!("couldn't change Start with Windows: {e}")))?;
    }
    sync_speed_item(&state, &s);
    let _ = app.emit("settings-changed", &s); // every window (theme)
    Ok(s)
}

#[tauri::command]
async fn set_proxy_password(state: State<'_, AppState>, password: Option<String>) -> Res<()> {
    state.engine.set_proxy_password(password.as_deref().filter(|p| !p.is_empty()))
}

#[tauri::command]
async fn site_logins_list(state: State<'_, AppState>) -> Res<Vec<SiteLogin>> {
    state.engine.site_logins()
}

#[tauri::command]
async fn site_login_save(state: State<'_, AppState>, url_pattern: String, username: String, password: Option<String>) -> Res<SiteLogin> {
    state.engine.save_site_login(&url_pattern, &username, password.as_deref())
}

#[tauri::command]
async fn site_login_delete(state: State<'_, AppState>, id: i64) -> Res<()> {
    state.engine.delete_site_login(id)
}

// ---------------------------------------------------------------- queues (S08)

#[tauri::command]
async fn queues_list(state: State<'_, AppState>) -> Res<Vec<Queue>> {
    state.engine.queues()
}

#[tauri::command]
async fn queue_create(state: State<'_, AppState>, name: String) -> Res<Queue> {
    state.engine.create_queue(&name)
}

#[tauri::command]
async fn queue_update(state: State<'_, AppState>, id: i64, patch: QueuePatch) -> Res<Queue> {
    state.engine.update_queue(id, &patch)
}

#[tauri::command]
async fn queue_delete(state: State<'_, AppState>, id: i64) -> Res<()> {
    state.engine.delete_queue(id).await
}

#[tauri::command]
async fn queue_add(state: State<'_, AppState>, queue_id: i64, ids: Vec<i64>) -> Res<()> {
    state.engine.queue_add(queue_id, &ids)
}

#[tauri::command]
async fn queue_remove(state: State<'_, AppState>, ids: Vec<i64>) -> Res<()> {
    state.engine.queue_remove(&ids)
}

#[tauri::command]
async fn queue_reorder(state: State<'_, AppState>, queue_id: i64, ids: Vec<i64>) -> Res<()> {
    state.engine.queue_reorder(queue_id, &ids)
}

#[tauri::command]
async fn queue_start(state: State<'_, AppState>, id: i64) -> Res<()> {
    state.engine.start_queue(id)
}

#[tauri::command]
async fn queue_stop(state: State<'_, AppState>, id: i64) -> Res<()> {
    state.engine.stop_queue(id).await
}

#[tauri::command]
async fn schedule_set(state: State<'_, AppState>, queue_id: i64, schedule: Option<Schedule>) -> Res<Queue> {
    state.engine.set_schedule(queue_id, schedule.as_ref())
}

/// S04: open (or bring forward) a download's progress window.
#[tauri::command]
async fn show_progress(app: AppHandle, id: i64) -> Res<()> {
    browser::open_progress_window(&app, id).map_err(other)
}

/// Add URL's prefill: the link on the Windows clipboard, if there's exactly one. Read here
/// rather than in the page, which would need focus and a permission prompt in WebView2.
#[tauri::command]
fn clipboard_link() -> Option<String> {
    system::clipboard_link()
}

/// Called by the main window when the 60 s countdown after a queue finished runs out.
#[tauri::command]
async fn when_done_run(app: AppHandle, action: String, program: Option<String>) -> Res<()> {
    system::when_done(&app, &action, program.as_deref()).map_err(other)
}

// ---------------------------------------------------------------- catch windows (S03)

fn catch_of(state: &AppState, cid: u64) -> Res<CatchInfo> {
    state.catches.lock().unwrap().get(&cid).cloned().ok_or_else(|| other("this download was already handled"))
}

#[tauri::command]
async fn get_catch(state: State<'_, AppState>, cid: u64) -> Res<CatchView> {
    let c = catch_of(&state, cid)?;
    Ok(CatchView {
        url: c.final_url.unwrap_or(c.url),
        file_name: c.file_name,
        size: c.size.filter(|s| *s >= 0),
        mime: c.mime,
        tab_url: c.tab_url,
        source: c.source.unwrap_or_else(|| "browser".into()),
    })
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
        source: Some(c.source.clone().unwrap_or_else(|| "browser".into())),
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

// ---------------------------------------------------------------- tray (S14)

fn sync_speed_item(state: &AppState, s: &Settings) {
    if let Some(item) = state.speed_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(s.speed_limit_on && s.speed_limit_kbps.is_some());
        let _ = item.set_enabled(s.speed_limit_kbps.is_some());
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "add", "Add URL…", true, None::<&str>)?;
    let speed = CheckMenuItem::with_id(app, "speed", "Speed limit", true, false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause_all", "Pause all", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "Exit", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &add, &sep, &speed, &pause, &PredefinedMenuItem::separator(app)?, &exit])?;
    {
        let state = app.state::<AppState>();
        *state.speed_item.lock().unwrap() = Some(speed);
        sync_speed_item(&state, &state.engine.settings());
    }
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("Annexb Downloader")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => browser::show_main(app),
            "add" => {
                browser::show_main(app);
                let _ = app.emit_to("main", "ui-command", "add-url");
            }
            "speed" => {
                let state = app.state::<AppState>();
                let mut s = state.engine.settings();
                s.speed_limit_on = !s.speed_limit_on;
                if let Ok(s) = state.engine.set_settings(s) {
                    sync_speed_item(&state, &s);
                    let _ = app.emit("settings-changed", &s);
                }
            }
            "pause_all" => {
                let engine = app.state::<AppState>().engine.clone();
                tauri::async_runtime::spawn(async move { engine.pause_all().await });
            }
            "exit" => quit(app),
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

fn quit(app: &AppHandle) {
    app.state::<AppState>().quitting.store(true, Ordering::Relaxed);
    app.exit(0);
}

// ---------------------------------------------------------------- engine events

fn forward_events(app: AppHandle, engine: Engine) {
    let mut rx = engine.subscribe();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            let ev = match rx.recv().await {
                Ok(ev) => ev,
                Err(RecvError::Lagged(_)) => continue, // the next progress event catches up
                Err(RecvError::Closed) => break,
            };
            let _ = app.emit("dm-event", &ev);
            match &ev {
                Event::State { id, status: Status::Connecting, error: None } => {
                    // a download starting: open its progress window if the user wants one
                    // (not for queues and batches, which would open dozens)
                    let s = engine.settings();
                    if s.show_progress_window {
                        let in_running_queue = engine.db().queue_of(*id).ok().flatten()
                            .and_then(|q| engine.queues().ok()?.into_iter().find(|x| x.id == q))
                            .is_some_and(|q| q.is_running);
                        let batch = engine.download(*id).map(|d| d.source == "batch").unwrap_or(true);
                        if !in_running_queue && !batch {
                            let (app2, id2) = (app.clone(), *id);
                            let _ = app.run_on_main_thread(move || { let _ = browser::open_progress_window(&app2, id2); });
                        }
                    }
                    let busy = engine.downloads().map(|ds| ds.iter().any(|d| engine.is_running(d.id))).unwrap_or(false);
                    app.state::<AppState>().keep_awake.set(busy);
                }
                Event::State { .. } => {
                    // keep the PC awake while anything downloads
                    let busy = engine.downloads().map(|ds| ds.iter().any(|d| engine.is_running(d.id))).unwrap_or(false);
                    app.state::<AppState>().keep_awake.set(busy);
                }
                Event::Done { id, .. } => {
                    let s = engine.settings();
                    let d = engine.download(*id).ok();
                    let in_running_queue = engine
                        .db()
                        .queue_of(*id)
                        .ok()
                        .flatten()
                        .and_then(|q| engine.queues().ok()?.into_iter().find(|x| x.id == q))
                        .is_some_and(|q| q.is_running);
                    // one window per file you started yourself; not for batches or queues
                    if s.show_done_dialog && !in_running_queue && d.is_some_and(|d| d.source != "batch") {
                        let _ = browser::open_done_window(&app, *id);
                    }
                }
                Event::QueueFinished { name, when_done, program_path, .. } if when_done != "nothing" => {
                    browser::show_main(&app);
                    let _ = app.emit_to(
                        "main",
                        "when-done",
                        serde_json::json!({ "queue": name, "action": when_done, "program": program_path }),
                    );
                }
                _ => {}
            }
        }
    });
}

/// A link was copied somewhere: offer it if it looks like a file we'd download.
fn on_copied_url(app: &AppHandle, url: String) {
    let state = app.state::<AppState>();
    if !state.engine.settings().clipboard_monitor {
        return;
    }
    // already in the list (e.g. "Copy link" in our own menu)
    if state.engine.downloads().map(|ds| ds.iter().any(|d| d.url == url)).unwrap_or(false) {
        return;
    }
    let ext = url::Url::parse(&url)
        .ok()
        .and_then(|u| u.path_segments().and_then(|mut s| s.next_back().map(str::to_string)))
        .and_then(|last| last.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()));
    let known: Vec<String> = state.engine.db().categories().map(|cs| cs.into_iter().flat_map(|c| c.extensions).collect()).unwrap_or_default();
    if !ext.is_some_and(|e| known.contains(&e)) {
        return; // a web page, not a file
    }
    let cid = state.next_catch.fetch_add(1, Ordering::Relaxed);
    state.catches.lock().unwrap().insert(cid, CatchInfo { url, source: Some("clipboard".into()), ..Default::default() });
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let _ = browser::open_catch_window(&app2, cid);
    });
}

pub fn run() {
    let app = tauri::Builder::default()
        // Must be first: a second launch (e.g. from the Start menu) just shows this window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| browser::show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let default_dir = app.path().download_dir().unwrap_or_else(|_| data_dir.join("Downloads"));
            let engine = Engine::open(&data_dir.join("data.db"), default_dir.clone(), EngineConfig::default())?;
            engine.set_credentials(Arc::new(system::WindowsCredentials));
            if let Err(e) = engine.apply_saved_settings() {
                eprintln!("saved settings not applied: {e}"); // e.g. a proxy that no longer parses
            }

            app.manage(AppState {
                engine: engine.clone(),
                default_dir,
                catches: Mutex::new(HashMap::new()),
                next_catch: AtomicU64::new(1),
                keep_awake: system::KeepAwake::start(),
                speed_item: Mutex::new(None),
                quitting: AtomicBool::new(false),
            });
            forward_events(app.handle().clone(), engine.clone());

            // Resume whatever was downloading when the app last closed or crashed, and the
            // queues that were running; then check schedules every 30 s.
            let recovered = engine.recover()?;
            let e2 = engine.clone();
            tauri::async_runtime::spawn(async move {
                for id in recovered {
                    let _ = e2.start(id);
                }
                let _ = e2.resume_queues();
                e2.start_scheduler(Duration::from_secs(30));
            });

            if let Err(e) = browser::register_native_host(&data_dir) {
                eprintln!("couldn't register the browser host: {e}");
            }
            browser::start_pipe_server(app.handle().clone());
            build_tray(app)?;
            let handle = app.handle().clone();
            system::watch_clipboard(move |url| on_copied_url(&handle, url));

            // Started by the browser host or at Windows start: stay in the tray.
            if !std::env::args().any(|a| a == "--background") {
                browser::show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window keeps the app running in the tray, like most download managers.
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !window.app_handle().state::<AppState>().quitting.load(Ordering::Relaxed) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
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
            refresh_url,
            set_speed_limit,
            categories_list,
            category_update,
            default_dir,
            open_file,
            open_folder,
            settings_get,
            settings_set,
            set_proxy_password,
            site_logins_list,
            site_login_save,
            site_login_delete,
            queues_list,
            queue_create,
            queue_update,
            queue_delete,
            queue_add,
            queue_remove,
            queue_reorder,
            queue_start,
            queue_stop,
            schedule_set,
            when_done_run,
            clipboard_link,
            show_progress,
            get_catch,
            probe_catch,
            accept_catch,
            cancel_catch
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| match event {
        // Hidden main window + closed pop-ups must not quit the app; only "Exit" does.
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        RunEvent::Exit => {
            // Save every download's progress; resume them next launch.
            let engine = app.state::<AppState>().engine.clone();
            tauri::async_runtime::block_on(async move { engine.shutdown().await });
        }
        _ => {}
    });
}
