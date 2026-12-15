//! Edge cases from replica/test-plan.md (case IDs in each test name's doc comment).

use dm_core::testserver::{ServerOpts, Stats, serve};
use dm_core::*;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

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

async fn server(file: PathBuf, opts: ServerOpts) -> (String, Arc<Stats>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let stats = Arc::new(Stats::default());
    tokio::spawn(serve(listener, file, opts, stats.clone()));
    (format!("http://127.0.0.1:{port}/files/test.bin"), stats)
}

fn engine(tmp: &Path, n: u32) -> Engine {
    let cfg = EngineConfig { max_connections: n, min_split: 256 * 1024, flush_every: Duration::from_millis(100), retry_delays: vec![], ..Default::default() };
    Engine::open(&tmp.join("dm.db"), tmp.join("out"), cfg).unwrap()
}

async fn finish(e: &Engine, id: i64) -> Download {
    tokio::time::timeout(Duration::from_secs(60), e.wait(id)).await.expect("finished in time");
    e.download(id).unwrap()
}

/// F01-E7: the same file caught twice and started together must not share a .part file.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_copies_of_one_file_at_once() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 6 * MB, 1);
    let (url, _) = server(src.clone(), ServerOpts { rate_per_conn: Some(8 * MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 4);
    let a = e.add(AddRequest { url: url.clone(), start: false, ..Default::default() }).await.unwrap();
    let b = e.add(AddRequest { url, start: false, ..Default::default() }).await.unwrap();
    e.start(a.id).unwrap();
    e.start(b.id).unwrap();
    let (a, b) = (finish(&e, a.id).await, finish(&e, b.id).await);
    assert_eq!((a.status, b.status), (Status::Done, Status::Done), "{:?} {:?}", a.error_text, b.error_text);
    assert_ne!(a.file_name, b.file_name, "two files on disk");
    let out = tmp.path().join("out");
    assert_eq!(sha(&out.join(&a.file_name)), sha(&src), "first copy intact");
    assert_eq!(sha(&out.join(&b.file_name)), sha(&src), "second copy intact");
}

/// F01-E7 (start twice): pressing Start twice runs one task.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn start_twice_runs_once() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 2 * MB, 2);
    let (url, _) = server(src.clone(), ServerOpts::default()).await;
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: false, ..Default::default() }).await.unwrap();
    e.start(d.id).unwrap();
    e.start(d.id).unwrap();
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done);
    assert_eq!(sha(&tmp.path().join("out").join(&d.file_name)), sha(&src));
}

/// F02-E3: names with accents and emoji from Content-Disposition filename*.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unicode_file_name() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", MB, 3);
    let cd = "attachment; filename=\"resume.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%F0%9F%93%84.pdf".to_string();
    let (url, _) = server(src.clone(), ServerOpts { content_disposition: Some(cd), ..Default::default() }).await;
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    assert_eq!(d.file_name, "résumé 📄.pdf");
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done);
    assert_eq!(sha(&tmp.path().join("out/Documents").join("résumé 📄.pdf")), sha(&src));
}

/// F02-E2 / F02-E4: Windows-illegal and very long names are made safe.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn illegal_and_long_names() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 100_000, 4);
    let long = format!("{}.zip", "x".repeat(300));
    for (header, check) in [
        ("attachment; filename=\"a<b>:c?.zip\"".to_string(), Box::new(|n: &str| n == "a_b__c_.zip") as Box<dyn Fn(&str) -> bool>),
        ("attachment; filename=\"CON.txt\"".to_string(), Box::new(|n: &str| n == "_CON.txt")),
        (format!("attachment; filename=\"{long}\""), Box::new(|n: &str| n.chars().count() <= 200 && n.ends_with(".zip"))),
    ] {
        let (url, _) = server(src.clone(), ServerOpts { content_disposition: Some(header.clone()), ..Default::default() }).await;
        let e = engine(&tmp.path().join(format!("e{}", header.len())), 2);
        let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
        assert!(check(&d.file_name), "{header} -> {}", d.file_name);
        let d = finish(&e, d.id).await;
        assert_eq!(d.status, Status::Done, "{header}: {:?}", d.error_text);
        assert_eq!(sha(&Path::new(&d.save_dir).join(&d.file_name)), sha(&src));
    }
}

/// F02-E7: a redirect is followed, and resume uses the final URL.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn redirect_is_followed() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 4 * MB, 5);
    let (url, stats) = server(src.clone(), ServerOpts { rate_per_conn: Some(2 * MB), ..Default::default() }).await;
    let short = url.replace("/files/test.bin", "/redirect/go");
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url: short, start: true, ..Default::default() }).await.unwrap();
    assert!(d.final_url.as_deref().unwrap_or("").ends_with("/files/test.bin"), "{:?}", d.final_url);
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));
    assert!(stats.ranges.lock().unwrap().iter().filter(|r| r.starts_with("bytes=")).count() >= 4);
}

/// F02-E8: an empty file finishes as 0 bytes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn empty_file() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 0, 6);
    let (url, _) = server(src, ServerOpts::default()).await;
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert_eq!(std::fs::metadata(tmp.path().join("out/test.bin")).unwrap().len(), 0);
}

/// F02-N3: a save folder that can't be created fails that download, not the app.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unwritable_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", MB, 7);
    let (url, _) = server(src.clone(), ServerOpts::default()).await;
    std::fs::write(tmp.path().join("blocker"), b"a file, not a folder").unwrap();
    let e = engine(tmp.path(), 4);
    let bad = tmp.path().join("blocker").join("sub");
    let d = e.add(AddRequest { url: url.clone(), save_dir: Some(bad.to_string_lossy().into()), start: true, ..Default::default() }).await.unwrap();
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Error);
    assert!(d.error_text.is_some());
    // the engine still works
    let ok = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    assert_eq!(finish(&e, ok.id).await.status, Status::Done);
}

/// F03-E2: pause and resume ten times quickly.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pause_resume_ten_times() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 8 * MB, 8);
    let (url, _) = server(src.clone(), ServerOpts { rate_per_conn: Some(512 * 1024), ..Default::default() }).await;
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(120)).await;
        e.pause(d.id).await.unwrap();
        assert_eq!(e.download(d.id).unwrap().status, Status::Paused);
        e.start(d.id).unwrap();
    }
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));
}

/// F03-E3: if the file changed on the server (other ETag), start over instead of mixing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn changed_file_restarts() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 6 * MB, 9);
    let (url, stats) = server(src.clone(), ServerOpts { rate_per_conn: Some(2 * MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 2);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(700)).await;
    e.pause(d.id).await.unwrap();
    assert!(e.download(d.id).unwrap().downloaded_bytes > 0);
    // pretend we started against an older version of the file
    e.db().exec_for_test(&format!("UPDATE downloads SET etag = '\"old\"' WHERE id = {}", d.id)).unwrap();
    stats.ranges.lock().unwrap().clear();
    e.start(d.id).unwrap();
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert_eq!(sha(&tmp.path().join("out/test.bin")), sha(&src));
    let ranges = stats.ranges.lock().unwrap().clone();
    let starts_at_zero = ranges.iter().filter(|r| r.starts_with("bytes=0-")).count();
    assert!(starts_at_zero >= 2, "probe + a fresh first segment from byte 0: {ranges:?}");
}

/// F03-E7: deleting a running download stops it and removes its .part.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delete_while_downloading() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 8 * MB, 10);
    let (url, _) = server(src, ServerOpts { rate_per_conn: Some(MB), ..Default::default() }).await;
    let e = engine(tmp.path(), 2);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let part = e.download(d.id).unwrap().temp_path.expect("has a .part");
    assert!(Path::new(&part).exists());
    e.delete(d.id, false).await.unwrap();
    assert!(!e.is_running(d.id));
    assert!(e.download(d.id).is_err(), "row gone");
    assert!(!Path::new(&part).exists(), ".part removed");
}

/// A link with no extension (`/files/export`) that serves an Excel file is saved as `.xlsx`,
/// so Windows can open it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn extension_from_content_type() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 64 * 1024, 11);
    let opts = ServerOpts {
        content_disposition: Some("attachment".into()),
        content_type: Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".into()),
        ..Default::default()
    };
    let (url, _) = server(src.clone(), opts).await;
    let url = url.replace("/files/test.bin", "/files/export");
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap();
    assert_eq!(d.file_name, "export.xlsx");
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Done, "{:?}", d.error_text);
    assert_eq!(sha(&tmp.path().join("out/Documents/export.xlsx")), sha(&src));
}

/// The browser named it `report.pdf` but the server answers with a web page (expired link,
/// sign-in page): fail with a clear message instead of saving a PDF that won't open.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn web_page_instead_of_document_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let src = make_file(tmp.path(), "a.bin", 1024, 12);
    let (url, _) = server(src, ServerOpts::default()).await;
    let url = url.replace("/files/test.bin", "/page.html");
    let e = engine(tmp.path(), 4);
    let d = e.add(AddRequest { url, file_name: Some("report.pdf".into()), start: true, ..Default::default() }).await.unwrap();
    let d = finish(&e, d.id).await;
    assert_eq!(d.status, Status::Error);
    assert!(d.error_text.unwrap_or_default().contains("web page"));
    assert!(!tmp.path().join("out/Documents/report.pdf").exists());
}
