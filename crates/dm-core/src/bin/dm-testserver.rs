//! dm-testserver <file> [--port 8787] [--no-ranges] [--rate-kbps N] [--make-mb N] [--log]
//! With --make-mb, first writes N MiB of pseudo-random data to <file> if it does not exist.
//! Serves one file at http://127.0.0.1:<port>/<anything> for manual and scripted tests.

use dm_core::testserver::{ServerOpts, Stats, serve};
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(file) = args.first().cloned() else {
        eprintln!("usage: dm-testserver <file> [--port 8787] [--no-ranges] [--rate-kbps N]");
        std::process::exit(2);
    };
    let mut port = 8787u16;
    let mut opts = ServerOpts::default();
    let mut it = args.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--port" => port = it.next().and_then(|v| v.parse().ok()).expect("--port N"),
            "--no-ranges" => opts.ranges = false,
            "--log" => opts.log = true,
            "--make-mb" => {
                let mb: u64 = it.next().and_then(|v| v.parse().ok()).expect("--make-mb N");
                if !std::path::Path::new(&file).exists() { make(&file, mb * 1024 * 1024); }
            }
            "--rate-kbps" => opts.rate_per_conn = it.next().and_then(|v| v.parse::<u64>().ok()).map(|k| k * 1024),
            other => {
                eprintln!("unknown argument {other}");
                std::process::exit(2);
            }
        }
    }
    opts.file_name = std::path::Path::new(&file).file_name().unwrap().to_string_lossy().into_owned();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("bind");
    println!("serving {file} on http://127.0.0.1:{port}/{}", opts.file_name);
    serve(listener, file.into(), opts, Arc::new(Stats::default())).await;
}

/// Pseudo-random bytes (xorshift), so a byte written at the wrong offset is always caught.
fn make(path: &str, size: u64) {
    use std::io::Write;
    if let Some(dir) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(dir).unwrap();
    }
    let mut out = std::io::BufWriter::with_capacity(1 << 22, std::fs::File::create(path).expect("create"));
    let mut x: u64 = 0x9E3779B97F4A7C15;
    let mut written = 0u64;
    let mut block = vec![0u8; 1 << 20];
    while written < size {
        for c in block.chunks_exact_mut(8) {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            c.copy_from_slice(&x.to_le_bytes());
        }
        let n = (size - written).min(block.len() as u64) as usize;
        out.write_all(&block[..n]).unwrap();
        written += n as u64;
    }
    out.flush().unwrap();
    println!("made {path} ({size} bytes)");
}
