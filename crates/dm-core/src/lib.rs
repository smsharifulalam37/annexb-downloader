//! dm-core: the download engine. No UI. Used by the Tauri app and the `dm` CLI.
//!
//! - [`Engine`] runs downloads: probing, multi-connection segmented transfer with
//!   dynamic segmentation, pause/resume, and resume after a crash.
//! - [`db::Db`] is the SQLite store (schema in `migrations/`).
//! - [`testserver`] is a small HTTP server with range support and throttling,
//!   used by the tests and the crash-test script.

pub mod db;
pub mod engine;
pub mod error;
pub mod names;
pub mod probe;
pub mod testserver;
pub mod types;

pub use engine::{AddRequest, Engine, EngineConfig};
pub use error::{Error, Result};
pub use types::*;
