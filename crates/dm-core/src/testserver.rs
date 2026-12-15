//! A tiny HTTP/1.1 file server for tests: serves one file, supports `Range`, can throttle
//! each connection, and can pretend it doesn't support ranges. Never used by the app.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Debug, Clone)]
pub struct ServerOpts {
    /// Answer range requests with 206. If false, always send the whole file with 200.
    pub ranges: bool,
    /// Per-connection speed cap in bytes per second.
    pub rate_per_conn: Option<u64>,
    pub etag: String,
    pub file_name: String,
    /// Print one line per request (method, path, Range, Cookie) to stdout.
    pub log: bool,
    /// Answer 401 unless the Authorization header is exactly this, e.g. "Basic dTpw".
    pub require_auth: Option<String>,
    /// Send this Content-Disposition value instead of `attachment; filename="<file_name>"`.
    pub content_disposition: Option<String>,
    /// Send this Content-Type instead of `application/octet-stream`.
    pub content_type: Option<String>,
}

impl Default for ServerOpts {
    fn default() -> Self {
        ServerOpts { ranges: true, rate_per_conn: None, etag: "\"v1\"".into(), file_name: "test.bin".into(), log: false, require_auth: None, content_disposition: None, content_type: None }
    }
}

#[derive(Default)]
pub struct Stats {
    pub requests: AtomicUsize,
    pub range_requests: AtomicUsize,
    /// Drop this many upcoming connections without answering (simulates a network cut).
    pub fail_next: AtomicUsize,
    /// Requests in proxy form (`GET http://host/path`), i.e. sent through a proxy.
    pub proxied: AtomicUsize,
    /// Every Range header received, in order ("-" for none).
    pub ranges: std::sync::Mutex<Vec<String>>,
}

/// Serve `file` on `listener` until the task is dropped.
pub async fn serve(listener: TcpListener, file: PathBuf, opts: ServerOpts, stats: Arc<Stats>) {
    let opts = Arc::new(opts);
    loop {
        let Ok((sock, _)) = listener.accept().await else { continue };
        let (file, opts, stats) = (file.clone(), opts.clone(), stats.clone());
        tokio::spawn(async move {
            let _ = handle(sock, &file, &opts, &stats).await;
        });
    }
}

fn parse_range(v: &str, size: u64) -> Option<(u64, u64)> {
    let r = v.trim().strip_prefix("bytes=")?;
    let (a, b) = r.split_once('-')?;
    let start: u64 = a.trim().parse().ok()?;
    if size == 0 {
        return None; // nothing to range over
    }
    let end: u64 = if b.trim().is_empty() { size - 1 } else { b.trim().parse::<u64>().ok()?.min(size - 1) };
    (start <= end && start < size).then_some((start, end))
}

async fn handle(mut sock: TcpStream, file: &PathBuf, opts: &ServerOpts, stats: &Stats) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = sock.read(&mut tmp).await?;
        if n == 0 || buf.len() > 16 * 1024 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let full_path = parts.next().unwrap_or("/").to_string();
    // match on the path only: "/page.html?123" is still the page
    let path = full_path.split('?').next().unwrap_or("/").to_string();
    let headers: Vec<(String, String)> = lines
        .take_while(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    let header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    let range = header("range");
    if opts.log {
        println!("{method} {path} range={} cookie={} referer={}", range.as_deref().unwrap_or("-"), header("cookie").as_deref().unwrap_or("-"), header("referer").as_deref().unwrap_or("-"));
    }
    stats.requests.fetch_add(1, Ordering::Relaxed);
    if stats.fail_next.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1)).is_ok() {
        return Ok(()); // hang up without a response
    }

    stats.ranges.lock().unwrap().push(range.clone().unwrap_or_else(|| "-".into()));
    if path.starts_with("/redirect") {
        let head = format!("HTTP/1.1 302 Found
Location: /files/{}
Content-Length: 0
Connection: close

", opts.file_name);
        sock.write_all(head.as_bytes()).await?;
        return Ok(());
    }
    if path.starts_with("http://") {
        stats.proxied.fetch_add(1, Ordering::Relaxed);
    }
    if let Some(want) = &opts.require_auth {
        if header("authorization").as_deref() != Some(want.as_str()) {
            sock.write_all(b"HTTP/1.1 401 Unauthorized
WWW-Authenticate: Basic realm=\"test\"
Content-Length: 0
Connection: close

").await?;
            return Ok(());
        }
    }
    if path == "/page.html" {
        // A page linking to the file, for browser tests.
        let body = format!(
            "<!doctype html><title>test page</title><p style=\"font:16px sans-serif;padding:40px\"><a id=\"dl\" href=\"/files/{0}\">Download {0}</a></p>",
            opts.file_name
        );
        let head = format!("HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Content-Length: {}
Connection: close

", body.len());
        sock.write_all(head.as_bytes()).await?;
        sock.write_all(body.as_bytes()).await?;
        return Ok(());
    }
    if path.starts_with("/missing") {
        sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
        return Ok(());
    }

    let mut f = tokio::fs::File::open(file).await?;
    let size = f.metadata().await?.len();
    let ranged = if opts.ranges { range.as_deref().and_then(|r| parse_range(r, size)) } else { None };
    let (status, start, end) = match ranged {
        Some((s, e)) => {
            stats.range_requests.fetch_add(1, Ordering::Relaxed);
            ("206 Partial Content", s, e)
        }
        None => ("200 OK", 0, size.saturating_sub(1)),
    };
    let len = if size == 0 { 0 } else { end - start + 1 };
    let mut headers = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {len}\r\nContent-Type: {}\r\n\
         Content-Disposition: {}\r\nETag: {}\r\nConnection: close\r\n",
        opts.content_type.as_deref().unwrap_or("application/octet-stream"),
        opts.content_disposition.clone().unwrap_or_else(|| format!("attachment; filename=\"{}\"", opts.file_name)),
        opts.etag
    );
    if opts.ranges {
        headers.push_str("Accept-Ranges: bytes\r\n");
    }
    if ranged.is_some() {
        headers.push_str(&format!("Content-Range: bytes {start}-{end}/{size}\r\n"));
    }
    headers.push_str("\r\n");
    sock.write_all(headers.as_bytes()).await?;
    if method.eq_ignore_ascii_case("HEAD") || len == 0 {
        return Ok(());
    }

    f.seek(std::io::SeekFrom::Start(start)).await?;
    let chunk = 64 * 1024;
    let mut left = len;
    let mut data = vec![0u8; chunk];
    let pause = opts.rate_per_conn.map(|r| Duration::from_secs_f64(chunk as f64 / r.max(1) as f64));
    while left > 0 {
        let want = (left as usize).min(chunk);
        f.read_exact(&mut data[..want]).await?;
        sock.write_all(&data[..want]).await?;
        left -= want as u64;
        if let Some(p) = pause {
            tokio::time::sleep(p).await;
        }
    }
    sock.flush().await?;
    Ok(())
}
