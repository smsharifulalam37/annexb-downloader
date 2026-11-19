use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    Connecting,
    Downloading,
    Paused,
    Error,
    Done,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Queued => "queued",
            Status::Connecting => "connecting",
            Status::Downloading => "downloading",
            Status::Paused => "paused",
            Status::Error => "error",
            Status::Done => "done",
        }
    }
    pub fn parse(s: &str) -> Status {
        match s {
            "connecting" => Status::Connecting,
            "downloading" => Status::Downloading,
            "paused" => Status::Paused,
            "error" => Status::Error,
            "done" => Status::Done,
            _ => Status::Queued,
        }
    }
    pub fn is_active(self) -> bool {
        matches!(self, Status::Connecting | Status::Downloading)
    }
}

/// One row of the download list (S01) and the detail of S04.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub id: i64,
    pub url: String,
    pub final_url: Option<String>,
    pub file_name: String,
    pub save_dir: String,
    pub temp_path: Option<String>,
    pub category_id: Option<i64>,
    pub size_bytes: Option<u64>,
    pub downloaded_bytes: u64,
    pub status: Status,
    pub resumable: Option<bool>,
    pub max_connections: Option<u32>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub mime_type: Option<String>,
    pub referrer: Option<String>,
    pub user_agent: Option<String>,
    pub source: String,
    pub description: Option<String>,
    pub error_text: Option<String>,
    pub added_at: i64,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// This download's own speed cap in bytes per second, if any.
    pub speed_limit_bps: Option<u64>,
}

/// One byte range of a download. `end` is inclusive, as in HTTP `Range`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub id: i64,
    pub download_id: i64,
    pub start: u64,
    pub end: u64,
    pub downloaded: u64,
    pub status: String,
}

impl Segment {
    pub fn len(&self) -> u64 {
        self.end - self.start + 1
    }
    pub fn remaining(&self) -> u64 {
        self.len().saturating_sub(self.downloaded)
    }
    pub fn is_done(&self) -> bool {
        self.downloaded >= self.len()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub extensions: Vec<String>,
    pub save_dir: Option<String>,
    pub is_builtin: bool,
}

/// Headers from the browser that a download needs. Kept in memory only, never in the db.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestHeaders {
    pub referrer: Option<String>,
    pub user_agent: Option<String>,
    pub cookies: Option<String>,
    /// Basic auth from a saved site login. Filled in by the engine, never from outside.
    #[serde(skip)]
    pub auth: Option<(String, String)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentProgress {
    pub id: i64,
    pub start: u64,
    pub end: u64,
    pub downloaded: u64,
}

/// Events the engine sends to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    #[serde(rename_all = "camelCase")]
    Progress {
        id: i64,
        downloaded: u64,
        size: Option<u64>,
        speed_bps: u64,
        eta_s: Option<u64>,
        connections: u32,
        segments: Vec<SegmentProgress>,
    },
    #[serde(rename_all = "camelCase")]
    State {
        id: i64,
        status: Status,
        error: Option<String>,
    },
    Added(Download),
    #[serde(rename_all = "camelCase")]
    Done { id: i64, path: String },
    /// A queue started or stopped.
    Queue { id: i64, running: bool },
    /// A queue ran out of work. The app carries out `when_done` (shut down, sleep...).
    #[serde(rename_all = "camelCase")]
    QueueFinished { id: i64, name: String, when_done: String, program_path: Option<String> },
}
