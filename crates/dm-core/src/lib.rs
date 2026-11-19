//! dm-core: the download engine. No UI. Used by the Tauri app and the `dm` CLI.
//!
//! - [`Engine`] runs downloads: probing, multi-connection segmented transfer with
//!   dynamic segmentation, pause/resume, and resume after a crash.
//! - [`db::Db`] is the SQLite store (schema in `migrations/`).
//! - [`testserver`] is a small HTTP server with range support and throttling,
//!   used by the tests and the crash-test script.

pub mod credentials;
pub mod db;
pub mod engine;
pub mod error;
pub mod limiter;
pub mod names;
pub mod probe;
pub mod records;
pub mod schedule;
pub mod settings;
mod store;
pub mod testserver;
pub mod types;

pub use credentials::{Credentials, MemoryCredentials};
pub use engine::{AddRequest, Engine, EngineConfig};
pub use error::{Error, Result};
pub use records::*;
pub use settings::{ProxySettings, ServerLimit, Settings};
pub use types::*;
