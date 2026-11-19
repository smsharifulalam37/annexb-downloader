//! Windows integration: Credential Manager, start with Windows, keeping the PC awake,
//! when-done actions, and watching the clipboard.

use dm_core::Credentials;
use std::sync::mpsc;

const SERVICE: &str = "app.dm.desktop";

// ---------------------------------------------------------------- Credential Manager

/// Passwords in Windows Credential Manager ("Generic credentials", app.dm.desktop/...).
pub struct WindowsCredentials;

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
impl Credentials for WindowsCredentials {
    fn get(&self, key: &str) -> Option<String> {
        use windows_sys::Win32::Security::Credentials::*;
        let target = wide(&format!("{SERVICE}/{key}"));
        let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe {
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 || cred.is_null() {
                return None;
            }
            let c = &*cred;
            let blob = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize);
            let units: Vec<u16> = blob.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
            let s = String::from_utf16_lossy(&units);
            CredFree(cred as *const _);
            Some(s)
        }
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), String> {
        use windows_sys::Win32::Security::Credentials::*;
        let mut target = wide(&format!("{SERVICE}/{key}"));
        let mut user = wide(key);
        let mut blob: Vec<u8> = secret.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        unsafe {
            let mut c: CREDENTIALW = std::mem::zeroed();
            c.Type = CRED_TYPE_GENERIC;
            c.TargetName = target.as_mut_ptr();
            c.UserName = user.as_mut_ptr();
            c.CredentialBlobSize = blob.len() as u32;
            c.CredentialBlob = blob.as_mut_ptr();
            c.Persist = CRED_PERSIST_LOCAL_MACHINE; // this Windows user, survives restarts
            if CredWriteW(&c, 0) == 0 {
                return Err(format!("couldn't save the password ({})", std::io::Error::last_os_error()));
            }
        }
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        use windows_sys::Win32::Security::Credentials::*;
        let target = wide(&format!("{SERVICE}/{key}"));
        unsafe {
            CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0); // already gone is fine
        }
        Ok(())
    }
}

#[cfg(not(windows))]
impl Credentials for WindowsCredentials {
    fn get(&self, _key: &str) -> Option<String> {
        None
    }
    fn set(&self, _key: &str, _secret: &str) -> Result<(), String> {
        Err("not supported".into())
    }
    fn delete(&self, _key: &str) -> Result<(), String> {
        Ok(())
    }
}

// ---------------------------------------------------------------- start with Windows

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "Annexb Downloader";
/// Entries earlier builds wrote (unbranded, then the first name); removed so they never linger.
const LEGACY_RUN_VALUES: [&str; 2] = ["Download Manager", "Steadyhaul"];

#[cfg(windows)]
pub fn set_start_with_windows(on: bool) -> std::io::Result<()> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE)?;
    for old in LEGACY_RUN_VALUES {
        let _ = key.delete_value(old);
    }
    if on {
        let exe = std::env::current_exe()?;
        key.set_value(RUN_VALUE, &format!("\"{}\" --background", exe.display()))
    } else {
        match key.delete_value(RUN_VALUE) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            r => r,
        }
    }
}

#[cfg(not(windows))]
pub fn set_start_with_windows(_on: bool) -> std::io::Result<()> {
    Ok(())
}

// ---------------------------------------------------------------- keep awake

/// Keeps Windows from sleeping while anything downloads. The execution state belongs to a
/// thread, so one long-lived thread owns it.
pub struct KeepAwake(mpsc::Sender<bool>);

impl KeepAwake {
    pub fn start() -> KeepAwake {
        let (tx, rx) = mpsc::channel::<bool>();
        std::thread::Builder::new()
            .name("keep-awake".into())
            .spawn(move || {
                let mut on = false;
                while let Ok(want) = rx.recv() {
                    if want != on {
                        on = want;
                        #[cfg(windows)]
                        unsafe {
                            use windows_sys::Win32::System::Power::*;
                            SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
                        }
                    }
                }
            })
            .expect("keep-awake thread");
        KeepAwake(tx)
    }

    pub fn set(&self, on: bool) {
        let _ = self.0.send(on);
    }
}

// ---------------------------------------------------------------- when a queue is done

/// Carry out a queue's when-done action. Only called after the user's 60 s countdown ran out.
pub fn when_done(app: &tauri::AppHandle, action: &str, program: Option<&str>) -> Result<(), String> {
    use std::process::Command;
    let run = |exe: &str, args: &[&str]| Command::new(exe).args(args).spawn().map(|_| ()).map_err(|e| e.to_string());
    match action {
        "exit" => {
            app.exit(0);
            Ok(())
        }
        "shutdown" => run("shutdown.exe", &["/s", "/t", "0"]),
        "hibernate" => run("shutdown.exe", &["/h"]),
        // Sleeps, or hibernates if hibernation is switched on in Windows.
        "sleep" => run("rundll32.exe", &["powrprof.dll,SetSuspendState", "0,1,0"]),
        "run_program" => {
            let p = program.map(str::trim).filter(|p| !p.is_empty()).ok_or("no program chosen")?;
            Command::new(p).spawn().map(|_| ()).map_err(|e| format!("couldn't start {p}: {e}"))
        }
        "nothing" => Ok(()),
        other => Err(format!("unknown action {other}")),
    }
}

// ---------------------------------------------------------------- clipboard

/// Calls `on_url` when a single http(s) link is copied anywhere in Windows. Checks the
/// clipboard's change counter twice a second and only reads it when that changes.
pub fn watch_clipboard(on_url: impl Fn(String) + Send + 'static) {
    std::thread::Builder::new()
        .name("clipboard".into())
        .spawn(move || {
            let mut last_seq = clipboard_win::raw::seq_num();
            let mut last_url = String::new();
            loop {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let seq = clipboard_win::raw::seq_num();
                if seq == last_seq {
                    continue;
                }
                last_seq = seq;
                let Ok(text) = clipboard_win::get_clipboard_string() else { continue };
                if let Some(url) = single_url(&text) {
                    if url != last_url {
                        last_url = url.clone();
                        on_url(url);
                    }
                }
            }
        })
        .expect("clipboard thread");
}

/// The link on the clipboard right now, if it holds exactly one (for Add URL's prefill).
pub fn clipboard_link() -> Option<String> {
    clipboard_win::get_clipboard_string().ok().and_then(|t| single_url(&t))
}

/// The text is exactly one http(s) link (not a paragraph that happens to contain one).
pub fn single_url(text: &str) -> Option<String> {
    let t = text.trim();
    if t.len() > 2048 || t.contains(char::is_whitespace) {
        return None;
    }
    let u = url::Url::parse(t).ok()?;
    matches!(u.scheme(), "http" | "https").then(|| u.to_string()).filter(|_| u.host_str().is_some())
}

#[cfg(test)]
mod tests {
    #[test]
    fn single_url() {
        assert!(super::single_url("  https://x.test/a.zip \n").is_some());
        assert!(super::single_url("see https://x.test/a.zip").is_none());
        assert!(super::single_url("ftp://x.test/a.zip").is_none());
        assert!(super::single_url("just words").is_none());
    }
}
