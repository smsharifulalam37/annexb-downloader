//! User settings (S07 Options). Stored as one JSON row in the `settings` table, so adding a
//! setting never needs a migration. Missing keys take their defaults.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Connections per file, 1..=32.
    pub max_connections: u32,
    /// Total download speed cap across all downloads, in KB/s. None = no limit.
    pub speed_limit_kbps: Option<u64>,
    /// Whether the speed limit is switched on (the tray toggle flips this, keeping the number).
    pub speed_limit_on: bool,
    /// Fewer connections for particular servers, e.g. ones that ban download managers.
    pub server_limits: Vec<ServerLimit>,
    /// Where new downloads go. None = the Windows Downloads folder.
    pub default_dir: Option<String>,
    /// Whole-download retries after a network error (waits of 5, 15, 30, 30... s).
    pub retry_count: u32,
    pub proxy: ProxySettings,
    // ---- app behaviour (read by the app, stored here so there is one settings file)
    pub show_catch_prompt: bool,
    pub show_done_dialog: bool,
    /// Open a progress window (S04) for each download you start yourself.
    pub show_progress_window: bool,
    pub clipboard_monitor: bool,
    pub start_with_windows: bool,
    /// "system" | "light" | "dark"
    pub theme: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            max_connections: 8,
            speed_limit_kbps: None,
            speed_limit_on: false,
            server_limits: vec![],
            default_dir: None,
            retry_count: 3,
            proxy: ProxySettings::default(),
            show_catch_prompt: true,
            show_done_dialog: true,
            show_progress_window: false,
            clipboard_monitor: true,
            start_with_windows: false,
            theme: "system".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerLimit {
    /// `files.example.com` or `*.example.com`
    pub host: String,
    pub max: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProxySettings {
    /// "system" (Windows settings), "none", or "manual"
    pub mode: String,
    /// For manual: `host:port` or `http://host:port`
    pub address: Option<String>,
    pub username: Option<String>,
    /// Hosts that skip the proxy, e.g. `localhost, *.corp.example`
    pub bypass: Vec<String>,
}

impl Default for ProxySettings {
    fn default() -> Self {
        ProxySettings { mode: "system".into(), address: None, username: None, bypass: vec!["localhost".into(), "127.0.0.1".into()] }
    }
}

/// Credential Manager key of the proxy password.
pub const PROXY_SECRET: &str = "proxy";

pub fn host_matches(pattern: &str, host: &str) -> bool {
    let p = pattern.trim().to_ascii_lowercase();
    let h = host.to_ascii_lowercase();
    match p.strip_prefix("*.") {
        Some(base) => h == base || h.ends_with(&format!(".{base}")),
        None => h == p,
    }
}

impl Settings {
    pub fn clamp(mut self) -> Settings {
        self.max_connections = self.max_connections.clamp(1, 32);
        self.retry_count = self.retry_count.min(20);
        for l in &mut self.server_limits {
            l.max = l.max.clamp(1, 32);
        }
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            self.theme = "system".into();
        }
        if !matches!(self.proxy.mode.as_str(), "system" | "none" | "manual") {
            self.proxy.mode = "system".into();
        }
        self
    }

    /// The connection cap for a host, if a server limit covers it.
    pub fn server_limit_for(&self, host: &str) -> Option<u32> {
        self.server_limits.iter().filter(|l| host_matches(&l.host, host)).map(|l| l.max).min()
    }

    /// Effective speed cap in bytes per second (0 = none).
    pub fn speed_limit_bps(&self) -> u64 {
        match (self.speed_limit_on, self.speed_limit_kbps) {
            (true, Some(k)) if k > 0 => k * 1024,
            _ => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_keys_get_defaults() {
        let s: Settings = serde_json::from_str(r#"{"maxConnections": 4}"#).unwrap();
        assert_eq!(s.max_connections, 4);
        assert!(s.show_catch_prompt);
        assert_eq!(s.proxy.mode, "system");
    }

    #[test]
    fn host_patterns() {
        assert!(host_matches("*.example.com", "a.b.example.com"));
        assert!(host_matches("*.example.com", "example.com"));
        assert!(!host_matches("*.example.com", "badexample.com"));
        assert!(host_matches("Files.Example.com", "files.example.com"));
        let s = Settings { server_limits: vec![ServerLimit { host: "*.slow.test".into(), max: 2 }], ..Default::default() };
        assert_eq!(s.server_limit_for("cdn.slow.test"), Some(2));
        assert_eq!(s.server_limit_for("fast.test"), None);
    }

    #[test]
    fn speed_limit_needs_switch_and_number() {
        let mut s = Settings { speed_limit_kbps: Some(500), ..Default::default() };
        assert_eq!(s.speed_limit_bps(), 0);
        s.speed_limit_on = true;
        assert_eq!(s.speed_limit_bps(), 512_000);
    }
}
