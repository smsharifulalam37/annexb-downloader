//! End-to-end engine tests against the local test server.

use dm_core::testserver::{ServerOpts, Stats, serve};
use dm_core::{AddRequest, Engine, EngineConfig, Status};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

const MB: u64 = 1024 * 1024;

/// Deterministic pseudo-random bytes, so a wrong offset is always caught.
fn make_file(dir: &Path, size: u64) -> PathBuf {
    let p = dir.join("source.bin");
    let mut x: u64 = 0x9E3779B97F4A7C15;
    let mut buf = Vec::with_capacity(size as usize);
    while (buf.len() as u64) < size {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        buf.extend_from_slice(&x.to_le_bytes());
    }
    buf.truncate(size as usize);
    std::fs::write(&p, &buf).unwrap();
    p
}

fn sha(p: &Path) -> String {
    hex::encode(Sha256::digest(std::fs::read(p).unwrap()))
}

async fn start_server(file: PathBuf, opts: ServerOpts) -> (String, Arc<Stats>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let stats = Arc::new(Stats::default());
    tokio::spawn(serve(listener, file, opts, stats.clone()));
    (format!("http://{addr}/files/test.bin"), stats)
}

fn cfg(connections: u32) -> EngineConfig {
    EngineConfig { max_connections: connections, min_split: 256 * 1024, flush_every: Duration::from_millis(200), ..Default::default() }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn full_download_with_8_connections() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 24 * MB + 12345);
    let (url, stats) = start_server(src.clone(), ServerOpts::default()).await;
    let out = tmp.path().join("out");
    let engine = Engine::open(&tmp.path().join("dm.db"), out.clone(), cfg(8)).unwrap();

    let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    assert_eq!(d.file_name, "test.bin");
    assert_eq!(d.resumable, Some(true));
    engine.wait(d.id).await;

    let d = engine.download(d.id).unwrap();
    assert_eq!(d.status, Status::Done, "error: {:?}", d.error_text);
    // .bin isn't in any category, so it lands in the default folder
    let saved = out.join("test.bin");
    assert_eq!(sha(&saved), sha(&src));
    assert!(engine.segments(d.id).unwrap().is_empty(), "segments are cleared when done");
    assert!(stats.range_requests.load(Ordering::Relaxed) >= 8, "used several connections");
    assert!(!out.join("test.bin.part").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pause_then_resume_in_a_new_engine() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 16 * MB);
    let opts = ServerOpts { rate_per_conn: Some(2 * MB), ..Default::default() };
    let (url, _) = start_server(src.clone(), opts).await;
    let db = tmp.path().join("dm.db");
    let out = tmp.path().join("out");

    let id = {
        let engine = Engine::open(&db, out.clone(), cfg(4)).unwrap();
        let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        engine.pause(d.id).await.unwrap();
        let d = engine.download(d.id).unwrap();
        assert_eq!(d.status, Status::Paused);
        assert!(d.downloaded_bytes > MB && d.downloaded_bytes < 16 * MB, "partial: {}", d.downloaded_bytes);
        let saved: u64 = engine.segments(d.id).unwrap().iter().map(|s| s.downloaded).sum();
        assert_eq!(saved, d.downloaded_bytes);
        d.id
    }; // engine dropped, as if the app was closed

    let engine = Engine::open(&db, out.clone(), cfg(4)).unwrap();
    engine.start(id).unwrap();
    engine.wait(id).await;
    let d = engine.download(id).unwrap();
    assert_eq!(d.status, Status::Done, "error: {:?}", d.error_text);
    assert_eq!(sha(&out.join("test.bin")), sha(&src));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn more_connections_on_resume_split_segments() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 16 * MB);
    let opts = ServerOpts { rate_per_conn: Some(2 * MB), ..Default::default() };
    let (url, _) = start_server(src.clone(), opts).await;
    let db = tmp.path().join("dm.db");
    let out = tmp.path().join("out");

    let id = {
        let engine = Engine::open(&db, out.clone(), cfg(2)).unwrap();
        let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(600)).await;
        engine.pause(d.id).await.unwrap();
        assert_eq!(engine.segments(d.id).unwrap().len(), 2);
        d.id
    };

    // Same download, now allowed 8 connections: 6 idle workers must split the 2 segments.
    let engine = Engine::open(&db, out.clone(), cfg(8)).unwrap();
    engine.start(id).unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    let n = engine.segments(id).unwrap().len();
    assert!(n >= 6, "expected dynamic segmentation to add segments, got {n}");
    engine.wait(id).await;
    assert_eq!(engine.download(id).unwrap().status, Status::Done);
    assert_eq!(sha(&out.join("test.bin")), sha(&src));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn server_without_ranges_uses_one_connection() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 3 * MB + 7);
    let (url, stats) = start_server(src.clone(), ServerOpts { ranges: false, ..Default::default() }).await;
    let out = tmp.path().join("out");
    let engine = Engine::open(&tmp.path().join("dm.db"), out.clone(), cfg(8)).unwrap();

    let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    assert_eq!(d.resumable, Some(false));
    engine.wait(d.id).await;
    let d = engine.download(d.id).unwrap();
    assert_eq!(d.status, Status::Done, "error: {:?}", d.error_text);
    assert_eq!(sha(&out.join("test.bin")), sha(&src));
    assert_eq!(stats.range_requests.load(Ordering::Relaxed), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn existing_file_gets_a_new_name() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), MB);
    let (url, _) = start_server(src.clone(), ServerOpts::default()).await;
    let out = tmp.path().join("out");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("test.bin"), b"someone else's file").unwrap();
    let engine = Engine::open(&tmp.path().join("dm.db"), out.clone(), cfg(4)).unwrap();

    let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    engine.wait(d.id).await;
    let d = engine.download(d.id).unwrap();
    assert_eq!(d.file_name, "test (1).bin");
    assert_eq!(sha(&out.join("test (1).bin")), sha(&src));
    assert_eq!(std::fs::read(out.join("test.bin")).unwrap(), b"someone else's file");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn missing_file_is_an_error_not_a_crash() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 1000);
    let (url, _) = start_server(src, ServerOpts::default()).await;
    let engine = Engine::open(&tmp.path().join("dm.db"), tmp.path().join("out"), cfg(4)).unwrap();
    let bad = url.replace("/files/", "/missing/");
    let err = engine.add(AddRequest { url: bad, start: true, ..Default::default() }).await.unwrap_err();
    assert!(err.to_string().contains("404"), "{err}");
    assert!(engine.add(AddRequest { url: "not a url".into(), ..Default::default() }).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn network_cut_is_retried_until_it_works() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 2 * MB);
    let (url, stats) = start_server(src.clone(), ServerOpts::default()).await;
    let out = tmp.path().join("out");
    let mut c = cfg(4);
    c.max_retries = 0; // connections give up at once, so the download-level retry must do the work
    c.retry_delays = vec![Duration::from_millis(50); 4];
    let engine = Engine::open(&tmp.path().join("dm.db"), out.clone(), c).unwrap();

    let d = engine.add(AddRequest { url, start: false, ..Default::default() }).await.unwrap();
    stats.fail_next.store(3, Ordering::Relaxed); // the next 3 connections are cut
    engine.start(d.id).unwrap();
    engine.wait(d.id).await;
    let d = engine.download(d.id).unwrap();
    assert_eq!(d.status, Status::Done, "error: {:?}", d.error_text);
    assert_eq!(sha(&out.join("test.bin")), sha(&src));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn not_found_is_not_retried() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), 1000);
    let (url, stats) = start_server(src, ServerOpts::default()).await;
    let mut c = cfg(2);
    c.retry_delays = vec![Duration::from_millis(50); 4];
    let engine = Engine::open(&tmp.path().join("dm.db"), tmp.path().join("out"), c).unwrap();
    let d = engine.add(AddRequest { url: url.clone(), start: false, ..Default::default() }).await.unwrap();
    // point the saved download at a missing file
    let before = stats.requests.load(Ordering::Relaxed);
    engine.db().set_status(d.id, Status::Queued, None).unwrap();
    set_url(&tmp.path().join("dm.db"), d.id, &url.replace("/files/", "/missing/"));
    engine.start(d.id).unwrap();
    engine.wait(d.id).await;
    let d = engine.download(d.id).unwrap();
    assert_eq!(d.status, Status::Error);
    assert!(d.error_text.unwrap_or_default().contains("404"));
    assert_eq!(stats.requests.load(Ordering::Relaxed) - before, 1, "a 404 is tried once");
}

/// Change a download's URL behind the engine's back (simulates a link that went dead).
fn set_url(db: &Path, id: i64, url: &str) {
    let d = dm_core::db::Db::open(db).unwrap();
    d.set_url_for_test(id, url).unwrap();
}

/// Real HTTPS through Windows TLS. Needs the internet, so it only runs when asked:
///   cargo test -p dm-core --test engine -- --ignored https
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore]
async fn https_download_from_the_internet() {
    let tmp = tempfile::tempdir().unwrap();
    let engine = Engine::open(&tmp.path().join("dm.db"), tmp.path().join("out"), cfg(4)).unwrap();
    let url = "https://www.rust-lang.org/logos/rust-logo-512x512.png".to_string();
    let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    engine.wait(d.id).await;
    let d = engine.download(d.id).unwrap();
    assert_eq!(d.status, Status::Done, "error: {:?}", d.error_text);
    let bytes = std::fs::read(tmp.path().join("out").join("Images").join(&d.file_name)).unwrap();
    assert_eq!(&bytes[1..4], b"PNG");
    assert_eq!(bytes.len() as u64, d.size_bytes.unwrap());
}
