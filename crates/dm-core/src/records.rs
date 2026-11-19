//! Site logins, queues and schedules.

use serde::{Deserialize, Serialize};

/// A saved site login (S07 Site logins). The password is in the credential store under
/// `credential_key`, never in the database.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteLogin {
    pub id: i64,
    pub url_pattern: String,
    pub username: String,
    pub credential_key: String,
}

impl SiteLogin {
    /// `https://files.example.com/*` matches by prefix; a bare `files.example.com` or
    /// `*.example.com` matches by host.
    pub fn matches(&self, url: &str) -> bool {
        let p = self.url_pattern.trim();
        if p.contains("://") {
            return url.starts_with(p.trim_end_matches('*'));
        }
        url::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| crate::settings::host_matches(p, h))).unwrap_or(false)
    }
}

/// When a queue runs (S08 Schedule tab). Times are local wall-clock "HH:MM".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Schedule {
    /// "once" or "periodic"
    pub mode: String,
    pub start_time: Option<String>,
    pub stop_time: Option<String>,
    /// For "once": the local date "YYYY-MM-DD". None = the next time the start time comes.
    pub run_date: Option<String>,
    /// 1 = Monday ... 7 = Sunday. Empty = every day.
    pub days_of_week: Vec<u8>,
    pub repeat_minutes: Option<u32>,
    /// "nothing" | "exit" | "sleep" | "hibernate" | "shutdown" | "run_program"
    pub when_done: String,
    pub program_path: Option<String>,
    pub keep_awake: bool,
    #[serde(skip_deserializing)]
    pub last_run_at: Option<i64>,
}

impl Default for Schedule {
    fn default() -> Self {
        Schedule {
            mode: "once".into(),
            start_time: None,
            stop_time: None,
            run_date: None,
            days_of_week: vec![],
            repeat_minutes: None,
            when_done: "nothing".into(),
            program_path: None,
            keep_awake: true,
            last_run_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Queue {
    pub id: i64,
    pub name: String,
    /// "main" | "sync" | "custom"
    pub kind: String,
    pub files_at_once: u32,
    /// None = keep retrying failed files.
    pub max_retries: Option<u32>,
    pub retry_delay_s: u32,
    pub is_running: bool,
    pub schedule: Option<Schedule>,
    pub item_ids: Vec<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QueuePatch {
    pub name: Option<String>,
    pub files_at_once: Option<u32>,
    /// Some(None) = unlimited
    #[serde(default, deserialize_with = "double_option")]
    pub max_retries: Option<Option<u32>>,
    pub retry_delay_s: Option<u32>,
}

/// `"maxRetries": null` means "set to unlimited"; a missing key means "leave it".
fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<u32>>, D::Error> {
    Option::<u32>::deserialize(d).map(Some)
}
