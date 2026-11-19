use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
    #[error("the server answered {0}")]
    Status(u16),
    #[error("download {0} not found")]
    NotFound(i64),
    #[error("the server stopped supporting resume for this file")]
    NotResumable,
    /// A network problem worth retrying (connection dropped, all connections failed).
    #[error("{0}")]
    Transient(String),
    #[error("{0}")]
    Other(String),
}

impl Error {
    /// Retrying later might work: network trouble or a busy server. Disk errors, 404s and
    /// bad links are not retried.
    pub fn is_transient(&self) -> bool {
        match self {
            Error::Http(e) => !e.is_builder() && !e.is_redirect(),
            Error::Status(s) => *s >= 500 || *s == 408 || *s == 429,
            Error::Transient(_) => true,
            _ => false,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

// Tauri commands return errors to the UI as plain strings.
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}
