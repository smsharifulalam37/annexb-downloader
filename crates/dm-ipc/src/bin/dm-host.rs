//! dm-host: the native messaging host. Chrome or Edge starts it when the extension
//! connects, and talks to it over stdin/stdout. It relays each message to the app over a
//! named pipe, starting the app (in the background) if it isn't running.
//!
//! Lives next to dm-app.exe. Registered under
//! HKCU\Software\{Google\Chrome,Microsoft\Edge}\NativeMessagingHosts\app.dm.desktop.

#[cfg(windows)]
#[tokio::main(flavor = "current_thread")]
async fn main() {
    use dm_ipc::*;
    use std::time::Duration;

    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let pipe = pipe_name();
    let mut client: Option<Client> = None;

    while let Ok(Some(msg)) = read_native(&mut stdin).await {
        let id = serde_json::from_slice::<serde_json::Value>(&msg)
            .ok()
            .and_then(|v| v.get("id").and_then(|i| i.as_u64()))
            .unwrap_or(0);
        let is_ping = serde_json::from_slice::<Envelope<Request>>(&msg).map(|e| e.body == Request::Ping).unwrap_or(false);

        let reply: String = loop {
            if client.is_none() {
                // Ping must not start the app: it's the popup asking "is it running?"
                let wait = if is_ping { Duration::from_millis(300) } else { Duration::from_millis(500) };
                client = match Client::connect(&pipe, wait).await {
                    Ok(c) => Some(c),
                    Err(_) if is_ping => break reply_json(id, Response::Pong { running: false }),
                    Err(_) => match start_app() {
                        Ok(()) => match Client::connect(&pipe, Duration::from_secs(20)).await {
                            Ok(c) => Some(c),
                            Err(e) => break reply_json(id, Response::Error { message: format!("the app didn't start: {e}") }),
                        },
                        Err(e) => break reply_json(id, Response::Error { message: format!("can't start the app: {e}") }),
                    },
                };
            }
            let c = client.as_mut().expect("connected above");
            if is_ping {
                break reply_json(id, Response::Pong { running: true });
            }
            match c.call_raw(&msg).await {
                Ok(line) => break line,
                Err(_) => {
                    // The app quit since we connected. Reconnect once (starting it again).
                    client = None;
                    if let Ok(c) = Client::connect(&pipe, Duration::from_millis(200)).await {
                        client = Some(c);
                        continue;
                    }
                    if start_app().is_ok() {
                        client = Client::connect(&pipe, Duration::from_secs(20)).await.ok();
                    }
                    match client.as_mut() {
                        Some(c) => match c.call_raw(&msg).await {
                            Ok(line) => break line,
                            Err(e) => break reply_json(id, Response::Error { message: e.to_string() }),
                        },
                        None => break reply_json(id, Response::Error { message: "the app isn't running".into() }),
                    }
                }
            }
        };
        if write_native(&mut stdout, reply.as_bytes()).await.is_err() {
            break;
        }
    }
}

#[cfg(windows)]
fn reply_json(id: u64, body: dm_ipc::Response) -> String {
    serde_json::to_string(&dm_ipc::Envelope { id, body }).unwrap_or_default()
}

/// Start dm-app.exe from the same folder, without showing its main window.
#[cfg(windows)]
fn start_app() -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    let exe = std::env::current_exe()?;
    let app = exe.with_file_name("dm-app.exe");
    if !app.exists() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, format!("{} not found", app.display())));
    }
    std::process::Command::new(app)
        .arg("--background")
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP) // outlives the browser's host process
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    Ok(())
}

#[cfg(not(windows))]
fn main() {
    eprintln!("dm-host is Windows-only for now");
}
