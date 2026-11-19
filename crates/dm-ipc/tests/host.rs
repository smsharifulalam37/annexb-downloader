//! Runs the real dm-host.exe the way a browser does (framed JSON on stdin/stdout) against
//! a pipe server in this test process.
#![cfg(windows)]

use dm_ipc::*;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

async fn frame(stdin: &mut tokio::process::ChildStdin, json: &str) {
    write_native(stdin, json.as_bytes()).await.unwrap();
}

async fn reply(stdout: &mut tokio::process::ChildStdout) -> serde_json::Value {
    let raw = tokio::time::timeout(Duration::from_secs(10), read_native(stdout)).await.expect("reply in time").unwrap().unwrap();
    serde_json::from_slice(&raw).unwrap()
}

#[tokio::test]
async fn host_relays_to_the_app_pipe() {
    // A unique pipe so this test can't talk to a real running app.
    let name = format!(r"\\.\pipe\dm-test-{}", std::process::id());
    let server_name = name.clone();
    tokio::spawn(async move {
        serve(&server_name, |req: Envelope<Request>| async move {
            match req.body {
                Request::Hello { .. } => Response::Hello { app_version: "test".into(), enabled: true, catch_extensions: vec!["zip".into()] },
                Request::Catch(c) if c.url.ends_with(".zip") && c.cookies.as_deref() == Some("s=1") => Response::Accepted,
                Request::Catch(_) => Response::Declined { reason: "not a zip".into() },
                _ => Response::Error { message: "unexpected".into() },
            }
        })
        .await
        .unwrap();
    });
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut child = Command::new(env!("CARGO_BIN_EXE_dm-host"))
        .arg("chrome-extension://test/")
        .env("DM_TEST_PIPE", &name)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();

    frame(&mut stdin, r#"{"id":1,"type":"ping"}"#).await;
    let r = reply(&mut stdout).await;
    assert_eq!(r["id"], 1);
    assert_eq!(r["type"], "pong");
    assert_eq!(r["running"], true);

    frame(&mut stdin, r#"{"id":2,"type":"hello","extVersion":"0.1.0"}"#).await;
    let r = reply(&mut stdout).await;
    assert_eq!(r["type"], "hello");
    assert_eq!(r["catchExtensions"][0], "zip");

    frame(&mut stdin, r#"{"id":3,"type":"catch","url":"https://x.test/a.zip","cookies":"s=1"}"#).await;
    let r = reply(&mut stdout).await;
    assert_eq!((r["id"].as_u64(), r["type"].as_str()), (Some(3), Some("accepted")));

    frame(&mut stdin, r#"{"id":4,"type":"catch","url":"https://x.test/a.pdf"}"#).await;
    assert_eq!(reply(&mut stdout).await["type"], "declined");

    drop(stdin); // browser closes the port -> host exits
    let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await.unwrap().unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn ping_without_app_says_not_running() {
    let name = format!(r"\\.\pipe\dm-test-none-{}", std::process::id());
    let mut child = Command::new(env!("CARGO_BIN_EXE_dm-host"))
        .env("DM_TEST_PIPE", &name)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    frame(&mut stdin, r#"{"id":9,"type":"ping"}"#).await;
    let r = reply(&mut stdout).await;
    assert_eq!((r["type"].as_str(), r["running"].as_bool()), (Some("pong"), Some(false)));
}
