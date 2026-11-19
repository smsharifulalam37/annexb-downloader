//! Speed limits, server limits, proxy, site logins, refresh link, queues and the scheduler.

use dm_core::testserver::{ServerOpts, Stats, serve};
use dm_core::*;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

const MB: u64 = 1024 * 1024;

fn make_file(dir: &Path, name: &str, size: u64, seed: u64) -> PathBuf {
    let p = dir.join(name);
    let mut x: u64 = 0x9E3779B97F4A7C15 ^ seed;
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

async fn server(file: PathBuf, opts: ServerOpts) -> (String, Arc<Stats>, u16) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let stats = Arc::new(Stats::default());
    tokio::spawn(serve(listener, file, opts, stats.clone()));
    (format!("http://127.0.0.1:{port}/files/test.bin"), stats, port)
}

fn cfg(n: u32) -> EngineConfig {
    EngineConfig { max_connections: n, min_split: 256 * 1024, flush_every: Duration::from_millis(200), retry_delays: vec![], ..Default::default() }
}

fn engine(tmp: &Path, n: u32) -> Engine {
    Engine::open(&tmp.join("dm.db"), tmp.join("out"), cfg(n)).unwrap()
}

async fn get(e: &Engine, url: &str) -> Download {
    let d = e.add(AddRequest { url: url.into(), start: true, ..Default::default() }).await.unwrap();
    e.wait(d.id).await;
    e.download(d.id).unwrap()
}

// ---------------------------------------------------------------- limits, proxy, logins

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn global_speed_limit_holds_across_connections() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 4 * MB, 1);
    let (url, _, _) = server(src.clone(), ServerOpts::default()).await;
    let e = engine(tmp.path(), 8);
    let mut s = Settings { max_connections: 8, speed_limit_kbps: Some(2048), speed_limit_on: true, retry_count: 0, ..Default::default() };
    s = e.set_settings(s).unwrap();
    assert_eq!(s.speed_limit_bps(), 2 * MB);
    let t = Instant::now();
    let d = get(&e, &url).await;
    let secs = t.elapsed().as_secs_f64();
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert!(secs > 1.5, "4 MB at a 2 MB/s cap took only {secs:.2} s");
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn per_download_speed_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 3 * MB, 2);
    let (url, _, _) = server(src, ServerOpts::default()).await;
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: false, ..Default::default() }).await.unwrap();
    e.set_speed_limit(d.id, Some(1024)).unwrap(); // 1 MB/s
    let t = Instant::now();
    e.start(d.id).unwrap();
    e.wait(d.id).await;
    assert!(t.elapsed().as_secs_f64() > 1.8, "3 MB at 1 MB/s took {:?}", t.elapsed());
    assert_eq!(e.download(d.id).unwrap().status, Status::Done);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn server_limit_caps_connections() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 8 * MB, 3);
    let (url, _, _) = server(src, ServerOpts { rate_per_conn: Some(4 * MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 8);
    e.set_settings(Settings { max_connections: 8, retry_count: 0, server_limits: vec![ServerLimit { host: "127.0.0.1".into(), max: 2 }], ..Default::default() })
        .unwrap();
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    let mut rx = e.subscribe();
    let mut most = 0;
    let deadline = Instant::now() + Duration::from_secs(20);
    while e.is_running(d.id) && Instant::now() < deadline {
        if let Ok(Ok(Event::Progress { connections, .. })) = tokio::time::timeout(Duration::from_millis(300), rx.recv()).await {
            most = most.max(connections);
        }
    }
    e.wait(d.id).await;
    assert_eq!(e.download(d.id).unwrap().status, Status::Done);
    assert!(most <= 2 && most >= 1, "saw {most} connections");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn manual_proxy_is_used() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", MB, 4);
    // The test server doubles as a forward proxy: it serves the file for any URL.
    let (_, stats, port) = server(src.clone(), ServerOpts::default()).await;
    let e = engine(tmp.path(), 4);
    let mut s = Settings { retry_count: 0, ..Default::default() };
    s.proxy = ProxySettings { mode: "manual".into(), address: Some(format!("127.0.0.1:{port}")), username: None, bypass: vec![] };
    e.set_settings(s).unwrap();
    let d = get(&e, "http://downloads.example.invalid/files/test.bin").await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert!(stats.proxied.load(Ordering::Relaxed) >= 2, "requests went through the proxy");
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));

    let mut bad = e.settings();
    bad.proxy.address = None;
    assert!(e.set_settings(bad).is_err(), "manual proxy without an address is refused");
    assert_eq!(e.settings().proxy.address.as_deref(), Some(format!("127.0.0.1:{port}").as_str()), "old settings kept");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn site_login_is_sent() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", MB, 5);
    // "Basic " + base64("user:secret")
    let (url, _, _) = server(src.clone(), ServerOpts { require_auth: Some("Basic dXNlcjpzZWNyZXQ=".into()), ..Default::default() }).await;
    let e = engine(tmp.path(), 4);
    let err = e.add(AddRequest { url: url.clone(), ..Default::default() }).await.unwrap_err();
    assert!(err.to_string().contains("401"), "{err}");

    let creds = Arc::new(MemoryCredentials::default());
    e.set_credentials(creds.clone());
    let l = e.save_site_login("127.0.0.1", "user", Some("secret")).unwrap();
    assert_eq!(creds.get(&l.credential_key).as_deref(), Some("secret"), "password in the credential store");
    let d = get(&e, &url).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    e.delete_site_login(l.id).unwrap();
    assert!(creds.get(&l.credential_key).is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refresh_link_keeps_progress() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 8 * MB, 6);
    let other = make_file(tmp.path(), "b.bin", 3 * MB, 7);
    let (url1, _, _) = server(src.clone(), ServerOpts { rate_per_conn: Some(2 * MB), ..Default::default() }).await;
    let (url2, stats2, _) = server(src.clone(), ServerOpts::default()).await; // same file, new link
    let (url3, _, _) = server(other, ServerOpts::default()).await; // a different file
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url: url1, start: true, ..Default::default() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(900)).await;
    e.pause(d.id).await.unwrap();
    let before = e.download(d.id).unwrap().downloaded_bytes;
    assert!(before > 0 && before < 8 * MB);

    let err = e.refresh_url(d.id, &url3).await.unwrap_err();
    assert!(err.to_string().contains("different file"), "{err}");

    let r = e.refresh_url(d.id, &url2).await.unwrap();
    assert_eq!(r.url, url2);
    assert_eq!(r.downloaded_bytes, before, "progress kept");
    e.start(d.id).unwrap();
    e.wait(d.id).await;
    assert_eq!(e.download(d.id).unwrap().status, Status::Done);
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));
    assert!(stats2.range_requests.load(Ordering::Relaxed) > 0, "the rest came from the new link");
}

// ---------------------------------------------------------------- queues and scheduler

async fn add_later(e: &Engine, url: &str, name: &str) -> i64 {
    e.add(AddRequest { url: url.into(), file_name: Some(name.into()), start: false, ..Default::default() }).await.unwrap().id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn queue_runs_files_at_once_then_finishes() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 2 * MB, 8);
    let (url, _, _) = server(src, ServerOpts { rate_per_conn: Some(4 * MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 2);
    let mut ids = vec![];
    for i in 0..5 {
        ids.push(add_later(&e, &url, &format!("f{i}.bin")).await);
    }
    let q = e.create_queue("Tonight").unwrap();
    e.update_queue(q.id, &QueuePatch { files_at_once: Some(2), ..Default::default() }).unwrap();
    e.queue_add(q.id, &ids).unwrap();
    let mut rx = e.subscribe();
    e.start_queue(q.id).unwrap();

    let mut most = 0;
    let finished = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            most = most.max(ids.iter().filter(|i| e.is_running(**i)).count());
            if let Ok(Ok(Event::QueueFinished { id, when_done, .. })) = tokio::time::timeout(Duration::from_millis(50), rx.recv()).await {
                if id == q.id {
                    return when_done;
                }
            }
        }
    })
    .await
    .expect("queue finished");
    assert_eq!(finished, "nothing");
    assert!(most <= 2 && most >= 1, "ran {most} at once");
    for id in &ids {
        assert_eq!(e.download(*id).unwrap().status, Status::Done);
    }
    assert!(!e.queues().unwrap().iter().find(|x| x.id == q.id).unwrap().is_running);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn queue_retries_a_failed_file() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", MB, 9);
    let (url, stats, _) = server(src, ServerOpts::default()).await;
    let e = engine(tmp.path(), 2); // no download-level retries in cfg(): the queue must retry
    let id = add_later(&e, &url, "r.bin").await;
    let q = e.queues().unwrap().into_iter().find(|q| q.kind == "main").unwrap();
    e.update_queue(q.id, &QueuePatch { retry_delay_s: Some(1), max_retries: Some(Some(3)), ..Default::default() }).unwrap();
    e.queue_add(q.id, &[id]).unwrap();
    stats.fail_next.store(1, Ordering::Relaxed); // the first attempt's connection is cut
    let mut rx = e.subscribe();
    e.start_queue(q.id).unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(Event::QueueFinished { .. }) = rx.recv().await {
                return;
            }
        }
    })
    .await
    .expect("queue finished");
    assert_eq!(e.download(id).unwrap().status, Status::Done);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn queue_leaves_a_download_you_paused() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 4 * MB, 10);
    let (url, _, _) = server(src, ServerOpts { rate_per_conn: Some(MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 2);
    let a = add_later(&e, &url, "a.bin").await;
    let q = e.create_queue("Q").unwrap();
    e.queue_add(q.id, &[a]).unwrap();
    e.start_queue(q.id).unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    e.pause(a).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!e.is_running(a), "the queue didn't restart it");
    assert_eq!(e.download(a).unwrap().status, Status::Paused);
    e.stop_queue(q.id).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn scheduler_starts_and_stops_a_queue() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 16 * MB, 11);
    let (url, _, _) = server(src, ServerOpts { rate_per_conn: Some(MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 2);
    let a = add_later(&e, &url, "night.bin").await;
    let q = e.create_queue("Night").unwrap();
    e.queue_add(q.id, &[a]).unwrap();
    let s = Schedule { mode: "periodic".into(), start_time: Some("02:00".into()), stop_time: Some("07:00".into()), ..Default::default() };
    e.set_schedule(q.id, Some(&s)).unwrap();
    assert!(e.set_schedule(q.id, Some(&Schedule { start_time: Some("2am".into()), ..Default::default() })).is_err());

    let t = |h: &str| chrono::NaiveDateTime::parse_from_str(&format!("2026-11-16 {h}"), "%Y-%m-%d %H:%M").unwrap();
    e.scheduler_tick(t("01:59"));
    assert!(!e.is_running(a));
    e.scheduler_tick(t("02:00"));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(e.is_running(a), "started at 02:00");
    assert!(e.queues().unwrap().iter().find(|x| x.id == q.id).unwrap().schedule.as_ref().unwrap().last_run_at.is_some());
    e.scheduler_tick(t("07:00"));
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert!(!e.is_running(a), "stopped at 07:00");
    assert_eq!(e.download(a).unwrap().status, Status::Paused);
}
