//! The download engine.
//!
//! A resumable file of known size is split into segments (byte ranges), each downloaded
//! over its own HTTP/1.1 connection and written straight to its place in a preallocated
//! `.part` file. When a connection finishes its segment, it takes over half of the biggest
//! remaining one (dynamic segmentation), so every connection stays busy until the end.
//!
//! Progress is saved to SQLite every couple of seconds, after the file data is flushed,
//! so the database never claims bytes that aren't on disk. After a crash, each segment
//! resumes from its own saved position.
//!
//! Files that can't be resumed (no range support, or unknown size) download over one
//! connection and restart from zero if interrupted.

use crate::db::{Db, NewDownload};
use crate::error::{Error, Result};
use crate::names;
use crate::probe::{self, ProbeResult, apply_headers};
use crate::types::*;
use futures_util::StreamExt;
use reqwest::{Client, StatusCode, header};
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub struct EngineConfig {
    /// Connections per file (the S07 setting). 1..=32.
    pub max_connections: u32,
    /// A segment is only split if at least twice this much is left in it.
    pub min_split: u64,
    /// How often segment progress is saved to the database.
    pub flush_every: Duration,
    /// How often progress events are sent to the UI.
    pub progress_every: Duration,
    /// Failed attempts in a row before a connection gives up.
    pub max_retries: u32,
    /// Waits between whole-download retries after a network error. Empty = never retry.
    pub retry_delays: Vec<Duration>,
    pub user_agent: String,
}

impl Default for EngineConfig {
    fn default() -> Self {
        EngineConfig {
            max_connections: 8,
            min_split: 1024 * 1024,
            flush_every: Duration::from_secs(2),
            progress_every: Duration::from_millis(250),
            max_retries: 5,
            retry_delays: vec![Duration::from_secs(5), Duration::from_secs(15), Duration::from_secs(30)],
            user_agent: concat!("dm/", env!("CARGO_PKG_VERSION")).into(),
        }
    }
}

/// What the UI (S02/S03), the browser extension or the CLI sends to add a download.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AddRequest {
    pub url: String,
    pub file_name: Option<String>,
    pub save_dir: Option<String>,
    pub category_id: Option<i64>,
    pub start: bool,
    pub headers: RequestHeaders,
    pub max_connections: Option<u32>,
    pub source: Option<String>,
    pub description: Option<String>,
}

#[derive(Clone)]
pub struct Engine {
    inner: Arc<Inner>,
}

struct Inner {
    db: Db,
    client: Client,
    cfg: Mutex<EngineConfig>,
    default_dir: PathBuf,
    events: broadcast::Sender<Event>,
    tasks: Mutex<HashMap<i64, Task>>,
    headers: Mutex<HashMap<i64, RequestHeaders>>,
    next_task: AtomicU64,
}

struct Task {
    generation: u64,
    cancel: CancellationToken,
    handle: JoinHandle<()>,
}

enum Outcome {
    Done(PathBuf),
    Paused,
}

enum Transfer {
    Complete(u64),
    Paused,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    /// Open (or create) the database at `db_path`. New downloads default to `default_dir`.
    pub fn open(db_path: &Path, default_dir: PathBuf, cfg: EngineConfig) -> Result<Engine> {
        Self::with_db(Db::open(db_path)?, default_dir, cfg)
    }

    pub fn with_db(db: Db, default_dir: PathBuf, cfg: EngineConfig) -> Result<Engine> {
        let client = Client::builder()
            .http1_only() // several h2 streams share one TCP connection, so they don't add speed
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .user_agent(cfg.user_agent.clone())
            .build()?;
        let (events, _) = broadcast::channel(1024);
        Ok(Engine {
            inner: Arc::new(Inner {
                db,
                client,
                cfg: Mutex::new(cfg),
                default_dir,
                events,
                tasks: Mutex::new(HashMap::new()),
                headers: Mutex::new(HashMap::new()),
                next_task: AtomicU64::new(1),
            }),
        })
    }

    pub fn db(&self) -> &Db {
        &self.inner.db
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.inner.events.subscribe()
    }

    pub fn config(&self) -> EngineConfig {
        lock(&self.inner.cfg).clone()
    }

    pub fn set_config(&self, cfg: EngineConfig) {
        *lock(&self.inner.cfg) = cfg;
    }

    pub fn downloads(&self) -> Result<Vec<Download>> {
        self.inner.db.downloads()
    }

    pub fn download(&self, id: i64) -> Result<Download> {
        self.inner.db.download(id)
    }

    pub fn segments(&self, id: i64) -> Result<Vec<Segment>> {
        self.inner.db.segments(id)
    }

    pub fn is_running(&self, id: i64) -> bool {
        lock(&self.inner.tasks).contains_key(&id)
    }

    pub async fn probe(&self, url: &str, headers: &RequestHeaders) -> Result<ProbeResult> {
        probe::probe(&self.inner.client, url, headers).await
    }

    /// Probe the URL, add it to the list, and start it if asked.
    pub async fn add(&self, req: AddRequest) -> Result<Download> {
        let url = req.url.trim().to_string();
        url::Url::parse(&url).map_err(|e| Error::Other(format!("not a valid link: {e}")))?;
        let p = self.probe(&url, &req.headers).await?;
        let file_name = req.file_name.as_deref().map(names::sanitize).unwrap_or(p.file_name.clone());
        let db = &self.inner.db;
        let category = match req.category_id {
            Some(cid) => db.categories()?.into_iter().find(|c| c.id == cid),
            None => db.category_for(&file_name)?,
        };
        let save_dir = match (&req.save_dir, &category) {
            (Some(d), _) => PathBuf::from(d),
            (None, Some(c)) => match &c.save_dir {
                Some(d) => PathBuf::from(d),
                None if c.name == "General" => self.inner.default_dir.clone(),
                None => self.inner.default_dir.join(&c.name),
            },
            (None, None) => self.inner.default_dir.clone(),
        };
        let id = db.insert_download(&NewDownload {
            url,
            final_url: Some(p.final_url.clone()),
            file_name,
            save_dir: save_dir.to_string_lossy().into_owned(),
            category_id: category.map(|c| c.id),
            size_bytes: p.size,
            resumable: Some(p.resumable),
            max_connections: req.max_connections.map(|n| n.clamp(1, 32)),
            etag: p.etag,
            last_modified: p.last_modified,
            mime_type: p.mime,
            referrer: req.headers.referrer.clone(),
            user_agent: req.headers.user_agent.clone(),
            source: req.source.clone().unwrap_or_else(|| "manual".into()),
            description: req.description.clone(),
        })?;
        lock(&self.inner.headers).insert(id, req.headers);
        let d = db.download(id)?;
        let _ = self.inner.events.send(Event::Added(d.clone()));
        if req.start {
            self.start(id)?;
        }
        Ok(d)
    }

    /// Start or resume a download. Does nothing if it's already running or done.
    pub fn start(&self, id: i64) -> Result<()> {
        let d = self.inner.db.download(id)?;
        if d.status == Status::Done {
            return Ok(());
        }
        let mut tasks = lock(&self.inner.tasks);
        if tasks.contains_key(&id) {
            return Ok(());
        }
        let generation = self.inner.next_task.fetch_add(1, Ordering::Relaxed);
        let cancel = CancellationToken::new();
        let inner = self.inner.clone();
        let c2 = cancel.clone();
        let handle = tokio::spawn(async move { run_task(inner, id, generation, c2).await });
        tasks.insert(id, Task { generation, cancel, handle });
        Ok(())
    }

    /// Pause and wait until progress is saved.
    pub async fn pause(&self, id: i64) -> Result<()> {
        let task = lock(&self.inner.tasks).remove(&id);
        match task {
            Some(t) => {
                t.cancel.cancel();
                let _ = t.handle.await;
            }
            None => {
                let d = self.inner.db.download(id)?;
                if d.status == Status::Queued {
                    self.inner.db.set_status(id, Status::Paused, None)?;
                    self.emit_state(id, Status::Paused, None);
                }
            }
        }
        Ok(())
    }

    pub async fn pause_all(&self) {
        let ids: Vec<i64> = lock(&self.inner.tasks).keys().copied().collect();
        for id in ids {
            let _ = self.pause(id).await;
        }
    }

    /// App exit: save every running download's progress, but leave it marked as
    /// downloading so [`Engine::recover`] resumes it on the next launch, as after a crash.
    pub async fn shutdown(&self) {
        let ids: Vec<i64> = lock(&self.inner.tasks).keys().copied().collect();
        for id in &ids {
            let _ = self.pause(*id).await;
        }
        for id in ids {
            let _ = self.inner.db.set_status(id, Status::Downloading, None);
        }
    }

    /// Remove from the list. With `delete_files`, also delete the finished file.
    /// The `.part` file of an unfinished download is always deleted.
    pub async fn delete(&self, id: i64, delete_files: bool) -> Result<()> {
        self.pause(id).await?;
        let d = self.inner.db.download(id)?;
        if let Some(t) = &d.temp_path {
            let _ = std::fs::remove_file(t);
        }
        if delete_files && d.status == Status::Done {
            let _ = std::fs::remove_file(Path::new(&d.save_dir).join(&d.file_name));
        }
        lock(&self.inner.headers).remove(&id);
        self.inner.db.delete_download(id)
    }

    /// Call once at startup: anything that was downloading when the app died is set
    /// back to queued. Returns those ids; start them to resume.
    pub fn recover(&self) -> Result<Vec<i64>> {
        self.inner.db.recover_interrupted()
    }

    /// Wait until the download's task ends (done, paused or failed).
    pub async fn wait(&self, id: i64) {
        while self.is_running(id) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn emit_state(&self, id: i64, status: Status, error: Option<String>) {
        let _ = self.inner.events.send(Event::State { id, status, error });
    }
}

async fn run_task(inner: Arc<Inner>, id: i64, generation: u64, cancel: CancellationToken) {
    let delays = lock(&inner.cfg).retry_delays.clone();
    let mut attempt = 0usize;
    let result = loop {
        let r = run(&inner, id, &cancel).await;
        match &r {
            Err(e) if e.is_transient() && attempt < delays.len() && !cancel.is_cancelled() => {
                let wait = delays[attempt];
                attempt += 1;
                let msg = format!("{e}. Trying again in {} s ({attempt} of {})", wait.as_secs().max(1), delays.len());
                tracing::info!(id, %msg, "retrying");
                let _ = inner.db.set_status(id, Status::Connecting, Some(&msg));
                let _ = inner.events.send(Event::State { id, status: Status::Connecting, error: Some(msg) });
                tokio::select! {
                    _ = tokio::time::sleep(wait) => continue,
                    _ = cancel.cancelled() => break Ok(Outcome::Paused),
                }
            }
            _ => break r,
        }
    };
    let (status, error) = match &result {
        Ok(Outcome::Done(path)) => {
            let _ = inner.events.send(Event::Done { id, path: path.to_string_lossy().into_owned() });
            (Status::Done, None)
        }
        Ok(Outcome::Paused) => {
            let _ = inner.db.set_status(id, Status::Paused, None);
            (Status::Paused, None)
        }
        Err(e) => {
            let msg = e.to_string();
            tracing::warn!(id, error = %msg, "download failed");
            let _ = inner.db.set_status(id, Status::Error, Some(&msg));
            (Status::Error, Some(msg))
        }
    };
    let _ = inner.events.send(Event::State { id, status, error });
    let mut tasks = lock(&inner.tasks);
    if tasks.get(&id).is_some_and(|t| t.generation == generation) {
        tasks.remove(&id);
    }
}

async fn run(inner: &Arc<Inner>, id: i64, cancel: &CancellationToken) -> Result<Outcome> {
    let db = &inner.db;
    db.set_status(id, Status::Connecting, None)?;
    let _ = inner.events.send(Event::State { id, status: Status::Connecting, error: None });

    let d = db.download(id)?;
    let h = lock(&inner.headers).get(&id).cloned().unwrap_or_else(|| RequestHeaders {
        referrer: d.referrer.clone(),
        user_agent: d.user_agent.clone(),
        cookies: None,
    });

    let p = tokio::select! {
        r = probe::probe(&inner.client, &d.url, &h) => r?,
        _ = cancel.cancelled() => return Ok(Outcome::Paused),
    };

    // If the file on the server changed since we started, stitching old and new bytes
    // together would corrupt it: start over.
    let mut restart = false;
    if d.downloaded_bytes > 0 {
        if d.size_bytes != p.size || !p.resumable {
            restart = true;
        }
        if let (Some(a), Some(b)) = (&d.etag, &p.etag) {
            if a != b {
                restart = true;
            }
        }
    }
    db.update_probe(id, &p.final_url, p.size, p.resumable, p.etag.as_deref(), p.last_modified.as_deref(), p.mime.as_deref())?;

    let save_dir = PathBuf::from(&d.save_dir);
    std::fs::create_dir_all(&save_dir)?;
    let temp = match &d.temp_path {
        Some(t) => PathBuf::from(t),
        None => {
            let t = names::unique_path(&save_dir, &format!("{}.part", d.file_name));
            db.set_temp_path(id, &t.to_string_lossy())?;
            t
        }
    };
    if restart {
        db.delete_segments(id)?;
        let _ = std::fs::remove_file(&temp);
    }

    let cfg = lock(&inner.cfg).clone();
    let connections = d.max_connections.unwrap_or(cfg.max_connections).clamp(1, 32);
    let job = Job { inner: inner.clone(), id, url: p.final_url.clone(), headers: h, temp: temp.clone(), cfg, connections };

    let transfer = match p.size {
        Some(size) if p.resumable && size > 0 => match segmented(&job, size, cancel).await {
            Err(Error::NotResumable) => {
                db.set_resumable(id, false)?;
                db.delete_segments(id)?;
                single(&job, p.size, cancel).await?
            }
            other => other?,
        },
        _ => {
            db.delete_segments(id)?;
            single(&job, p.size, cancel).await?
        }
    };

    match transfer {
        Transfer::Paused => Ok(Outcome::Paused),
        Transfer::Complete(total) => {
            let target = names::unique_path(&save_dir, &d.file_name);
            rename_with_retry(&temp, &target).await?;
            let final_name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(d.file_name);
            db.mark_done(id, &final_name, total)?;
            Ok(Outcome::Done(target))
        }
    }
}

/// Antivirus scanners often hold a just-written file for a moment. Retry briefly.
async fn rename_with_retry(from: &Path, to: &Path) -> Result<()> {
    let mut last = None;
    for _ in 0..20 {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err(last.map(Error::Io).unwrap_or_else(|| Error::Other("rename failed".into())))
}

struct Job {
    inner: Arc<Inner>,
    id: i64,
    url: String,
    headers: RequestHeaders,
    temp: PathBuf,
    cfg: EngineConfig,
    connections: u32,
}

impl Job {
    fn emit(&self, e: Event) {
        let _ = self.inner.events.send(e);
    }
    fn set_downloading(&self) -> Result<()> {
        self.inner.db.set_status(self.id, Status::Downloading, None)?;
        self.emit(Event::State { id: self.id, status: Status::Downloading, error: None });
        Ok(())
    }
}

// ---------------------------------------------------------------- segmented

struct Slot {
    seg: Segment,
    active: bool,
}

struct Shared {
    slots: Vec<Slot>,
    file: File,
    not_resumable: bool,
    last_error: Option<String>,
}

/// Even ranges: as many as there are connections, but none smaller than `min_split`.
fn plan(size: u64, connections: u32, min_split: u64) -> Vec<(u64, u64)> {
    let count = (connections as u64).min((size / min_split.max(1)).max(1)).max(1);
    let chunk = size / count;
    (0..count)
        .map(|i| {
            let start = i * chunk;
            let end = if i == count - 1 { size - 1 } else { (i + 1) * chunk - 1 };
            (start, end)
        })
        .collect()
}

/// Saved segments must cover 0..size exactly, in order, with no overflow.
fn segments_valid(segs: &[Segment], size: u64) -> bool {
    let mut next = 0u64;
    for s in segs {
        if s.start != next || s.end < s.start || s.downloaded > s.len() {
            return false;
        }
        next = s.end + 1;
    }
    next == size
}

fn write_at(file: &File, mut buf: &[u8], mut pos: u64) -> std::io::Result<()> {
    while !buf.is_empty() {
        #[cfg(windows)]
        let n = std::os::windows::fs::FileExt::seek_write(file, buf, pos)?;
        #[cfg(unix)]
        let n = std::os::unix::fs::FileExt::write_at(file, buf, pos)?;
        if n == 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::WriteZero, "disk write returned 0"));
        }
        buf = &buf[n..];
        pos += n as u64;
    }
    Ok(())
}

async fn segmented(job: &Job, size: u64, cancel: &CancellationToken) -> Result<Transfer> {
    let db = &job.inner.db;
    let existed = job.temp.exists();
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&job.temp)?;
    if file.metadata()?.len() != size {
        file.set_len(size)?; // preallocate (sparse until written)
    }

    let mut segs = db.segments(job.id)?;
    if !existed || segs.is_empty() || !segments_valid(&segs, size) {
        segs = db.create_segments(job.id, &plan(size, job.connections, job.cfg.min_split))?;
    }
    let slots = segs
        .into_iter()
        .map(|mut s| {
            s.status = if s.is_done() { "done".into() } else { "pending".into() };
            Slot { seg: s, active: false }
        })
        .collect();
    let sync_handle = file.try_clone()?;
    let shared = Arc::new(Mutex::new(Shared { slots, file, not_resumable: false, last_error: None }));

    job.set_downloading()?;
    let work = cancel.child_token();
    let mut set = JoinSet::new();
    for _ in 0..job.connections {
        let w = Worker {
            shared: shared.clone(),
            client: job.inner.client.clone(),
            url: job.url.clone(),
            headers: job.headers.clone(),
            work: work.clone(),
            inner: job.inner.clone(),
            id: job.id,
            min_split: job.cfg.min_split,
            max_retries: job.cfg.max_retries,
        };
        set.spawn(async move { w.run().await });
    }

    let mut meter = SpeedMeter::default();
    let mut progress_tick = tokio::time::interval(job.cfg.progress_every);
    let mut flush_tick = tokio::time::interval(job.cfg.flush_every);
    flush_tick.tick().await; // the first tick is immediate
    loop {
        tokio::select! {
            joined = set.join_next() => match joined {
                None => break,
                Some(Ok(Ok(()))) => {}
                Some(Ok(Err(e))) => lock(&shared).last_error = Some(e.to_string()),
                Some(Err(e)) => lock(&shared).last_error = Some(format!("connection task failed: {e}")),
            },
            _ = progress_tick.tick() => emit_progress(job, &shared, size, &mut meter),
            _ = flush_tick.tick() => flush(job, &shared, &sync_handle)?,
        }
    }
    flush(job, &shared, &sync_handle)?;
    emit_progress(job, &shared, size, &mut meter);

    let st = lock(&shared);
    if st.not_resumable {
        return Err(Error::NotResumable);
    }
    if st.slots.iter().all(|s| s.seg.is_done()) {
        sync_handle.sync_all()?;
        return Ok(Transfer::Complete(size));
    }
    if cancel.is_cancelled() {
        return Ok(Transfer::Paused);
    }
    Err(Error::Transient(st.last_error.clone().unwrap_or_else(|| "all connections failed".into())))
}

/// Save progress. Snapshot first, then flush the file, then write the snapshot, so the
/// database never says more bytes are on disk than really are.
fn flush(job: &Job, shared: &Arc<Mutex<Shared>>, sync_handle: &File) -> Result<()> {
    let snapshot: Vec<Segment> = {
        let st = lock(shared);
        st.slots
            .iter()
            .map(|s| {
                let mut seg = s.seg.clone();
                seg.status = if seg.is_done() { "done" } else if s.active { "active" } else { "pending" }.into();
                seg
            })
            .collect()
    };
    tokio::task::block_in_place(|| sync_handle.sync_data())?;
    job.inner.db.save_progress(job.id, &snapshot)
}

fn emit_progress(job: &Job, shared: &Arc<Mutex<Shared>>, size: u64, meter: &mut SpeedMeter) {
    let (downloaded, connections, segments) = {
        let st = lock(shared);
        let downloaded: u64 = st.slots.iter().map(|s| s.seg.downloaded).sum();
        let connections = st.slots.iter().filter(|s| s.active).count() as u32;
        let segments = st
            .slots
            .iter()
            .map(|s| SegmentProgress { id: s.seg.id, start: s.seg.start, end: s.seg.end, downloaded: s.seg.downloaded })
            .collect();
        (downloaded, connections, segments)
    };
    let speed = meter.push(downloaded);
    let eta = (speed > 0).then(|| size.saturating_sub(downloaded) / speed);
    job.emit(Event::Progress { id: job.id, downloaded, size: Some(size), speed_bps: speed, eta_s: eta, connections, segments });
}

struct Worker {
    shared: Arc<Mutex<Shared>>,
    client: Client,
    url: String,
    headers: RequestHeaders,
    work: CancellationToken,
    inner: Arc<Inner>,
    id: i64,
    min_split: u64,
    max_retries: u32,
}

impl Worker {
    async fn run(self) -> Result<()> {
        let mut fails = 0u32;
        loop {
            if self.work.is_cancelled() {
                return Ok(());
            }
            let Some(seg_id) = self.pick()? else { return Ok(()) };
            match self.fetch(seg_id).await {
                Ok(()) => fails = 0,
                Err(Error::NotResumable) => {
                    self.release(seg_id);
                    lock(&self.shared).not_resumable = true;
                    self.work.cancel();
                    return Err(Error::NotResumable);
                }
                Err(e) => {
                    self.release(seg_id);
                    lock(&self.shared).last_error = Some(e.to_string());
                    fails += 1;
                    if fails > self.max_retries {
                        return Err(e);
                    }
                    let backoff = Duration::from_millis((500u64 << fails.min(5)).min(10_000));
                    tokio::select! {
                        _ = tokio::time::sleep(backoff) => {}
                        _ = self.work.cancelled() => return Ok(()),
                    }
                }
            }
        }
    }

    /// Take an idle unfinished segment, or split the biggest active one in half.
    fn pick(&self) -> Result<Option<i64>> {
        let mut st = lock(&self.shared);
        if let Some(i) = st.slots.iter().position(|s| !s.active && !s.seg.is_done()) {
            st.slots[i].active = true;
            return Ok(Some(st.slots[i].seg.id));
        }
        let biggest = st
            .slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.active && s.seg.remaining() >= 2 * self.min_split)
            .max_by_key(|(_, s)| s.seg.remaining())
            .map(|(i, _)| i);
        let Some(i) = biggest else { return Ok(None) };
        let old = &st.slots[i].seg;
        let pos = old.start + old.downloaded;
        let mid = pos + old.remaining() / 2;
        let (old_id, old_end) = (old.id, old.end);
        let new_id = self.inner.db.split_segment(self.id, old_id, mid - 1, mid, old_end)?;
        st.slots[i].seg.end = mid - 1;
        st.slots.push(Slot {
            seg: Segment { id: new_id, download_id: self.id, start: mid, end: old_end, downloaded: 0, status: "active".into() },
            active: true,
        });
        // keep slots in byte order so saved segments stay contiguous
        st.slots.sort_by_key(|s| s.seg.start);
        Ok(Some(new_id))
    }

    /// Download the rest of segment `seg_id`. Its position in `slots` can move when another
    /// worker splits and re-sorts, so it is looked up by id each time.
    async fn fetch(&self, seg_id: i64) -> Result<()> {
        let find = |st: &Shared| st.slots.iter().position(|s| s.seg.id == seg_id);
        let (from, to) = {
            let st = lock(&self.shared);
            let Some(i) = find(&st) else { return Ok(()) };
            let s = &st.slots[i].seg;
            (s.start + s.downloaded, s.end)
        };
        if from > to {
            let mut st = lock(&self.shared);
            if let Some(i) = find(&st) {
                st.slots[i].active = false;
            }
            return Ok(());
        }
        let rb = apply_headers(self.client.get(&self.url).header(header::RANGE, format!("bytes={from}-{to}")), &self.headers);
        let resp = tokio::select! {
            r = rb.send() => r?,
            _ = self.work.cancelled() => { self.release(seg_id); return Ok(()); }
        };
        match resp.status() {
            StatusCode::PARTIAL_CONTENT => {}
            StatusCode::OK => return Err(Error::NotResumable),
            s => return Err(Error::Status(s.as_u16())),
        }
        let mut stream = resp.bytes_stream();
        loop {
            let next = tokio::select! {
                n = stream.next() => n,
                _ = self.work.cancelled() => { self.release(seg_id); return Ok(()); }
            };
            match next {
                None => {
                    let st = lock(&self.shared);
                    let done = find(&st).map(|i| st.slots[i].seg.is_done()).unwrap_or(true);
                    drop(st);
                    if done {
                        self.release(seg_id);
                        return Ok(());
                    }
                    return Err(Error::Transient("the server closed the connection early".into()));
                }
                Some(Err(e)) => return Err(e.into()),
                Some(Ok(chunk)) => {
                    let mut guard = lock(&self.shared);
                    let Shared { slots, file, .. } = &mut *guard;
                    let Some(i) = slots.iter().position(|s| s.seg.id == seg_id) else { return Ok(()) };
                    let s = &mut slots[i];
                    let pos = s.seg.start + s.seg.downloaded;
                    if pos > s.seg.end {
                        // another connection took the rest of this segment
                        s.active = false;
                        return Ok(());
                    }
                    let take = (chunk.len() as u64).min(s.seg.end - pos + 1) as usize;
                    write_at(file, &chunk[..take], pos)?;
                    s.seg.downloaded += take as u64;
                    if s.seg.is_done() {
                        s.active = false;
                        return Ok(()); // dropping the stream closes the connection
                    }
                }
            }
        }
    }

    fn release(&self, seg_id: i64) {
        let mut st = lock(&self.shared);
        if let Some(i) = st.slots.iter().position(|s| s.seg.id == seg_id) {
            st.slots[i].active = false;
        }
    }
}

// ---------------------------------------------------------------- single connection

async fn single(job: &Job, size: Option<u64>, cancel: &CancellationToken) -> Result<Transfer> {
    let db = &job.inner.db;
    let rb = apply_headers(job.inner.client.get(&job.url), &job.headers);
    let resp = tokio::select! {
        r = rb.send() => r?,
        _ = cancel.cancelled() => return Ok(Transfer::Paused),
    };
    if !resp.status().is_success() {
        return Err(Error::Status(resp.status().as_u16()));
    }
    let size = size.or(resp.content_length());
    let mut out = std::io::BufWriter::with_capacity(1 << 20, File::create(&job.temp)?);
    db.set_downloaded(job.id, 0)?;
    job.set_downloading()?;

    let mut stream = resp.bytes_stream();
    let mut downloaded = 0u64;
    let mut meter = SpeedMeter::default();
    let (mut last_progress, mut last_flush) = (Instant::now(), Instant::now());
    loop {
        let next = tokio::select! {
            n = stream.next() => n,
            _ = cancel.cancelled() => {
                out.flush()?;
                db.set_downloaded(job.id, 0)?; // not resumable: it restarts from zero
                return Ok(Transfer::Paused);
            }
        };
        match next {
            None => break,
            Some(Err(e)) => return Err(e.into()),
            Some(Ok(chunk)) => {
                out.write_all(&chunk)?;
                downloaded += chunk.len() as u64;
            }
        }
        if last_progress.elapsed() >= job.cfg.progress_every {
            last_progress = Instant::now();
            let speed = meter.push(downloaded);
            let eta = size.and_then(|s| (speed > 0).then(|| s.saturating_sub(downloaded) / speed));
            job.emit(Event::Progress { id: job.id, downloaded, size, speed_bps: speed, eta_s: eta, connections: 1, segments: vec![] });
        }
        if last_flush.elapsed() >= job.cfg.flush_every {
            last_flush = Instant::now();
            db.set_downloaded(job.id, downloaded)?;
        }
    }
    out.flush()?;
    out.get_ref().sync_all()?;
    if let Some(s) = size {
        if downloaded != s {
            return Err(Error::Transient(format!("the server sent {downloaded} of {s} bytes")));
        }
    }
    job.emit(Event::Progress { id: job.id, downloaded, size: Some(downloaded), speed_bps: 0, eta_s: Some(0), connections: 0, segments: vec![] });
    Ok(Transfer::Complete(downloaded))
}

// ---------------------------------------------------------------- speed

/// Average speed over the last 3 seconds.
#[derive(Default)]
struct SpeedMeter {
    samples: VecDeque<(Instant, u64)>,
}

impl SpeedMeter {
    fn push(&mut self, total: u64) -> u64 {
        let now = Instant::now();
        self.samples.push_back((now, total));
        while self.samples.len() > 2 && now.duration_since(self.samples[0].0) > Duration::from_secs(3) {
            self.samples.pop_front();
        }
        let (t0, b0) = self.samples[0];
        let dt = now.duration_since(t0).as_secs_f64();
        if dt < 0.2 { 0 } else { (total.saturating_sub(b0) as f64 / dt) as u64 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_covers_file() {
        let p = plan(10_000_000, 8, 1 << 20);
        assert_eq!(p.len(), 8);
        assert_eq!(p[0].0, 0);
        assert_eq!(p.last().unwrap().1, 9_999_999);
        for w in p.windows(2) {
            assert_eq!(w[0].1 + 1, w[1].0);
        }
        assert_eq!(plan(100, 8, 1 << 20), vec![(0, 99)]); // tiny files get one segment
    }
}
