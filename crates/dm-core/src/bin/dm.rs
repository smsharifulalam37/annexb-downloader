//! dm: command-line front end to the engine, for testing without the UI.
//!
//!   dm get <url> --db <file> --dir <folder> [--connections N]
//!   dm resume --db <file> [--connections N]     resume everything a crash interrupted
//!   dm list --db <file>

use dm_core::{AddRequest, Engine, EngineConfig, Event, Status};
use std::path::PathBuf;
use std::time::Duration;

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("");
    let db = PathBuf::from(arg(&args, "--db").unwrap_or_else(|| "dm.db".into()));
    let dir = PathBuf::from(arg(&args, "--dir").unwrap_or_else(|| ".".into()));
    let mut cfg = EngineConfig::default();
    if let Some(n) = arg(&args, "--connections").and_then(|v| v.parse().ok()) {
        cfg.max_connections = n;
    }
    let engine = Engine::open(&db, dir, cfg).unwrap_or_else(|e| {
        eprintln!("can't open {}: {e}", db.display());
        std::process::exit(1)
    });

    let ids: Vec<i64> = match cmd {
        "get" => {
            let Some(url) = args.get(1).cloned() else {
                eprintln!("usage: dm get <url> --db <file> --dir <folder>");
                std::process::exit(2)
            };
            let d = engine.add(AddRequest { url, start: true, ..Default::default() }).await.unwrap_or_else(|e| {
                eprintln!("{e}");
                std::process::exit(1)
            });
            println!("added #{} {} ({} bytes, resumable: {:?})", d.id, d.file_name, d.size_bytes.unwrap_or(0), d.resumable);
            vec![d.id]
        }
        "resume" => {
            let ids = engine.recover().expect("recover");
            println!("resuming {ids:?}");
            for id in &ids {
                let d = engine.download(*id).unwrap();
                println!("  #{id} {} at {} of {} bytes", d.file_name, d.downloaded_bytes, d.size_bytes.unwrap_or(0));
                engine.start(*id).expect("start");
            }
            ids
        }
        "list" => {
            for d in engine.downloads().unwrap() {
                println!("#{} {:?} {} {}/{}", d.id, d.status, d.file_name, d.downloaded_bytes, d.size_bytes.unwrap_or(0));
            }
            return;
        }
        _ => {
            eprintln!("usage: dm get <url> | dm resume | dm list   (with --db <file>)");
            std::process::exit(2)
        }
    };

    let mut rx = engine.subscribe();
    let printer = tokio::spawn(async move {
        let mut last = std::time::Instant::now() - Duration::from_secs(1);
        while let Ok(ev) = rx.recv().await {
            match ev {
                Event::Progress { id, downloaded, size, speed_bps, connections, segments, .. } if last.elapsed() >= Duration::from_millis(500) => {
                    last = std::time::Instant::now();
                    let pct = size.map(|s| downloaded as f64 * 100.0 / s.max(1) as f64).unwrap_or(0.0);
                    println!(
                        "#{id} {pct:5.1}%  {:>8.2} MB/s  {connections} connections  {} segments",
                        speed_bps as f64 / 1_048_576.0,
                        segments.len()
                    );
                }
                Event::State { id, status, error } if status != Status::Downloading => {
                    println!("#{id} {status:?}{}", error.map(|e| format!(": {e}")).unwrap_or_default())
                }
                Event::Done { id, path } => println!("#{id} saved to {path}"),
                _ => {}
            }
        }
    });
    for id in ids {
        engine.wait(id).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    printer.abort();
}
