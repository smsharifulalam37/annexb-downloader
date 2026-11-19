//! Messages between the browser extension and the app, and the two transports they use:
//!
//! - **native messaging** (browser <-> `dm-host.exe`): 4-byte little-endian length + JSON
//! - **named pipe** (`dm-host.exe` <-> app): one JSON object per line
//!
//! Every message carries an `id` chosen by the extension; the reply has the same `id`.

use serde::{Deserialize, Serialize};
use std::future::Future;
use std::io;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

/// Native messaging host name, registered for Chrome and Edge.
pub const HOST_NAME: &str = "app.dm.desktop";

/// The development extension's fixed ID (from the `key` in extension/manifest.json).
/// Store builds get their own IDs, which are added here when they exist.
pub const ALLOWED_EXTENSION_IDS: &[&str] = &["phmmcfldpfikmoefibaafjbldaefclme"];

/// The Firefox build's add-on ID (browser_specific_settings.gecko.id).
pub const FIREFOX_EXTENSION_ID: &str = "download-manager@app.dm.desktop";

/// Browsers cap a message *to* the host at 4 GB and *from* the host at 1 MB.
pub const MAX_MESSAGE: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Envelope<T> {
    pub id: u64,
    #[serde(flatten)]
    pub body: T,
}

/// What the browser hands over for one download.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CatchInfo {
    pub url: String,
    pub final_url: Option<String>,
    pub file_name: Option<String>,
    pub size: Option<i64>,
    pub mime: Option<String>,
    pub referrer: Option<String>,
    pub tab_url: Option<String>,
    pub user_agent: Option<String>,
    /// `name=value; name2=value2` for the download URL only. Kept in memory, never stored.
    pub cookies: Option<String>,
    pub incognito: bool,
    /// "browser" (default), "clipboard"... Set by the app, not the extension.
    #[serde(skip_deserializing)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    #[serde(rename_all = "camelCase")]
    Hello { ext_version: String, #[serde(default)] browser: Option<String> },
    /// "Is the app running?" The host answers this itself without starting the app.
    Ping,
    Catch(CatchInfo),
    #[serde(rename_all = "camelCase")]
    CatchLinks {
        urls: Vec<String>,
        #[serde(default)]
        referrer: Option<String>,
        #[serde(default)]
        user_agent: Option<String>,
        #[serde(default)]
        cookies: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Response {
    #[serde(rename_all = "camelCase")]
    Hello { app_version: String, enabled: bool, catch_extensions: Vec<String> },
    Pong { running: bool },
    /// The app took the download; the browser should cancel its own copy.
    Accepted,
    /// The app doesn't want it; the browser keeps downloading.
    Declined { reason: String },
    Error { message: String },
}

// ---------------------------------------------------------------- native messaging framing

pub async fn read_native<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<Option<Vec<u8>>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len).await {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None), // browser closed the port
        Err(e) => return Err(e),
    }
    let n = u32::from_le_bytes(len) as usize;
    if n > 64 * MAX_MESSAGE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "message too large"));
    }
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf).await?;
    Ok(Some(buf))
}

pub async fn write_native<W: AsyncWrite + Unpin>(w: &mut W, json: &[u8]) -> io::Result<()> {
    if json.len() > MAX_MESSAGE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "reply over 1 MB"));
    }
    w.write_all(&(json.len() as u32).to_le_bytes()).await?;
    w.write_all(json).await?;
    w.flush().await
}

// ---------------------------------------------------------------- named pipe

/// One pipe per Windows user, so two people signed in on one PC don't collide.
pub fn pipe_name() -> String {
    #[cfg(debug_assertions)]
    if let Ok(p) = std::env::var("DM_TEST_PIPE") {
        return p; // tests only; release builds ignore it
    }
    let user: String = std::env::var("USERNAME")
        .unwrap_or_else(|_| "user".into())
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!(r"\\.\pipe\{HOST_NAME}-{user}")
}

/// Serve requests on the pipe until the process exits. Fails at once if another process
/// already owns the pipe (i.e. the app is already running).
#[cfg(windows)]
pub async fn serve<H, F>(name: &str, handler: H) -> io::Result<()>
where
    H: Fn(Envelope<Request>) -> F + Clone + Send + Sync + 'static,
    F: Future<Output = Response> + Send,
{
    use tokio::net::windows::named_pipe::ServerOptions;
    // first_pipe_instance: refuse to share the name with another process.
    // reject_remote_clients: only this PC. The default ACL lets only this user (and admins)
    // open it for writing.
    let mut server = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(name)?;
    loop {
        server.connect().await?;
        let connected = server;
        server = ServerOptions::new().reject_remote_clients(true).create(name)?;
        let h = handler.clone();
        tokio::spawn(async move {
            let _ = handle_conn(connected, h).await;
        });
    }
}

async fn handle_conn<S, H, F>(stream: S, handler: H) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
    H: Fn(Envelope<Request>) -> F,
    F: Future<Output = Response>,
{
    let (r, mut w) = tokio::io::split(stream);
    let mut lines = BufReader::new(r).lines();
    while let Some(line) = lines.next_line().await? {
        if line.len() > MAX_MESSAGE * 4 {
            break;
        }
        let reply = match serde_json::from_str::<Envelope<Request>>(&line) {
            Ok(req) => {
                let id = req.id;
                Envelope { id, body: handler(req).await }
            }
            Err(e) => Envelope { id: 0, body: Response::Error { message: format!("bad request: {e}") } },
        };
        let mut out = serde_json::to_vec(&reply)?;
        out.push(b'\n');
        w.write_all(&out).await?;
        w.flush().await?;
    }
    Ok(())
}

/// A connection to the app's pipe, used by `dm-host`.
#[cfg(windows)]
pub struct Client {
    reader: tokio::io::Lines<BufReader<tokio::io::ReadHalf<tokio::net::windows::named_pipe::NamedPipeClient>>>,
    writer: tokio::io::WriteHalf<tokio::net::windows::named_pipe::NamedPipeClient>,
}

#[cfg(windows)]
impl Client {
    /// Connect, retrying while the pipe is busy or not created yet, up to `wait`.
    pub async fn connect(name: &str, wait: Duration) -> io::Result<Client> {
        use tokio::net::windows::named_pipe::ClientOptions;
        const ERROR_PIPE_BUSY: i32 = 231;
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            match ClientOptions::new().open(name) {
                Ok(c) => {
                    let (r, w) = tokio::io::split(c);
                    return Ok(Client { reader: BufReader::new(r).lines(), writer: w });
                }
                Err(e) if (e.kind() == io::ErrorKind::NotFound || e.raw_os_error() == Some(ERROR_PIPE_BUSY))
                    && tokio::time::Instant::now() < deadline =>
                {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                Err(e) => return Err(e),
            }
        }
    }

    /// Send one raw JSON request line and wait for its reply line.
    pub async fn call_raw(&mut self, json: &[u8]) -> io::Result<String> {
        let mut out = json.to_vec();
        out.retain(|b| *b != b'\n' && *b != b'\r'); // one message per line
        out.push(b'\n');
        self.writer.write_all(&out).await?;
        self.writer.flush().await?;
        self.reader
            .next_line()
            .await?
            .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "the app closed the connection"))
    }

    pub async fn call(&mut self, req: &Envelope<Request>) -> io::Result<Envelope<Response>> {
        let line = self.call_raw(&serde_json::to_vec(req)?).await?;
        serde_json::from_str(&line).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_format() {
        let j = r#"{"id":7,"type":"catch","url":"https://x/a.zip","size":-1,"cookies":"a=1"}"#;
        let e: Envelope<Request> = serde_json::from_str(j).unwrap();
        assert_eq!(e.id, 7);
        let Request::Catch(c) = e.body else { panic!() };
        assert_eq!(c.url, "https://x/a.zip");
        assert_eq!(c.cookies.as_deref(), Some("a=1"));
        let out = serde_json::to_string(&Envelope { id: 7, body: Response::Accepted }).unwrap();
        assert_eq!(out, r#"{"id":7,"type":"accepted"}"#);
        let p: Envelope<Request> = serde_json::from_str(r#"{"id":1,"type":"ping"}"#).unwrap();
        assert_eq!(p.body, Request::Ping);
    }

    #[tokio::test]
    async fn native_framing_roundtrip() {
        let mut buf = Vec::new();
        write_native(&mut buf, br#"{"a":1}"#).await.unwrap();
        assert_eq!(&buf[..4], &7u32.to_le_bytes());
        let mut r = &buf[..];
        assert_eq!(read_native(&mut r).await.unwrap().unwrap(), br#"{"a":1}"#);
        assert!(read_native(&mut r).await.unwrap().is_none());
    }
}
