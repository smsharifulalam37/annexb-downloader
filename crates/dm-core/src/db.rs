//! SQLite store. One connection behind a mutex: the app is single-user and every
//! write is small, so this is simpler than a pool and plenty fast.

use crate::error::{Error, Result};
use crate::types::*;
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::path::Path;
use std::sync::Mutex;

const MIGRATIONS: &[(i64, &str)] = &[(1, include_str!("../migrations/0001_init.sql"))];

const BUILTIN_CATEGORIES: &[(&str, &str)] = &[
    ("General", "[]"),
    ("Compressed", r#"["zip","rar","7z","tar","gz","bz2","xz","zst","iso","cab"]"#),
    ("Documents", r#"["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","rtf","odt","epub","csv"]"#),
    ("Music", r#"["mp3","flac","wav","aac","m4a","ogg","opus","wma"]"#),
    ("Video", r#"["mp4","mkv","avi","mov","webm","wmv","flv","m4v","ts"]"#),
    ("Programs", r#"["exe","msi","msix","appx","bat","apk","dmg","deb","rpm"]"#),
    ("Images", r#"["jpg","jpeg","png","gif","webp","bmp","svg","tiff","heic","avif"]"#),
];

pub struct Db {
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Default)]
pub struct NewDownload {
    pub url: String,
    pub final_url: Option<String>,
    pub file_name: String,
    pub save_dir: String,
    pub category_id: Option<i64>,
    pub size_bytes: Option<u64>,
    pub resumable: Option<bool>,
    pub max_connections: Option<u32>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub mime_type: Option<String>,
    pub referrer: Option<String>,
    pub user_agent: Option<String>,
    pub source: String,
    pub description: Option<String>,
}

const DOWNLOAD_COLS: &str = "id, url, final_url, file_name, save_dir, temp_path, category_id, size_bytes,
    downloaded_bytes, status, resumable, max_connections, etag, last_modified, mime_type, referrer,
    user_agent, source, description, error_text, added_at, started_at, finished_at, speed_limit_bps";

fn download_from_row(r: &Row) -> rusqlite::Result<Download> {
    Ok(Download {
        id: r.get(0)?,
        url: r.get(1)?,
        final_url: r.get(2)?,
        file_name: r.get(3)?,
        save_dir: r.get(4)?,
        temp_path: r.get(5)?,
        category_id: r.get(6)?,
        size_bytes: r.get::<_, Option<i64>>(7)?.map(|v| v as u64),
        downloaded_bytes: r.get::<_, i64>(8)? as u64,
        status: Status::parse(&r.get::<_, String>(9)?),
        resumable: r.get::<_, Option<i64>>(10)?.map(|v| v != 0),
        max_connections: r.get::<_, Option<i64>>(11)?.map(|v| v as u32),
        etag: r.get(12)?,
        last_modified: r.get(13)?,
        mime_type: r.get(14)?,
        referrer: r.get(15)?,
        user_agent: r.get(16)?,
        source: r.get(17)?,
        description: r.get(18)?,
        error_text: r.get(19)?,
        added_at: r.get(20)?,
        started_at: r.get(21)?,
        finished_at: r.get(22)?,
        speed_limit_bps: r.get::<_, Option<i64>>(23)?.map(|v| v as u64),
    })
}

fn segment_from_row(r: &Row) -> rusqlite::Result<Segment> {
    Ok(Segment {
        id: r.get(0)?,
        download_id: r.get(1)?,
        start: r.get::<_, i64>(2)? as u64,
        end: r.get::<_, i64>(3)? as u64,
        downloaded: r.get::<_, i64>(4)? as u64,
        status: r.get(5)?,
    })
}

impl Db {
    pub fn open(path: &Path) -> Result<Db> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Db> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Db> {
        let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")?;
        let db = Db { conn: Mutex::new(conn) };
        db.migrate()?;
        db.seed()?;
        Ok(db)
    }

    pub(crate) fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic while holding the lock leaves the connection usable; recover it.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn migrate(&self) -> Result<()> {
        let mut c = self.lock();
        let has: i64 = c.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='schema_version'",
            [],
            |r| r.get(0),
        )?;
        let current: i64 = if has == 0 {
            0
        } else {
            c.query_row("SELECT max(version) FROM schema_version", [], |r| r.get(0))?
        };
        for (v, sql) in MIGRATIONS {
            if *v > current {
                let tx = c.transaction()?;
                tx.execute_batch(sql)?;
                tx.execute("DELETE FROM schema_version", [])?;
                tx.execute("INSERT INTO schema_version VALUES (?1)", [v])?;
                tx.commit()?;
            }
        }
        Ok(())
    }

    fn seed(&self) -> Result<()> {
        let mut c = self.lock();
        let n: i64 = c.query_row("SELECT count(*) FROM categories", [], |r| r.get(0))?;
        if n > 0 {
            return Ok(());
        }
        let now = now_ms();
        let tx = c.transaction()?;
        for (i, (name, exts)) in BUILTIN_CATEGORIES.iter().enumerate() {
            tx.execute(
                "INSERT INTO categories (name, extensions, is_builtin, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, 1, ?3, ?4, ?4)",
                params![name, exts, i as i64, now],
            )?;
        }
        for (name, kind) in [("Main", "main"), ("Sync", "sync")] {
            tx.execute(
                "INSERT INTO queues (name, kind, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
                params![name, kind, now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    // ---- categories ----

    pub fn categories(&self) -> Result<Vec<Category>> {
        let c = self.lock();
        let mut st = c.prepare("SELECT id, name, extensions, save_dir, is_builtin FROM categories ORDER BY sort_order, name")?;
        let rows = st
            .query_map([], |r| {
                let exts: String = r.get(2)?;
                Ok(Category {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    extensions: serde_json::from_str(&exts).unwrap_or_default(),
                    save_dir: r.get(3)?,
                    is_builtin: r.get::<_, i64>(4)? != 0,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// The category whose extension list contains this file's extension, else General.
    pub fn category_for(&self, file_name: &str) -> Result<Option<Category>> {
        let ext = file_name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
        let cats = self.categories()?;
        if let Some(ext) = ext {
            if let Some(c) = cats.iter().find(|c| c.extensions.iter().any(|e| *e == ext)) {
                return Ok(Some(c.clone()));
            }
        }
        Ok(cats.into_iter().find(|c| c.name == "General"))
    }

    // ---- downloads ----

    pub fn insert_download(&self, d: &NewDownload) -> Result<i64> {
        let c = self.lock();
        let now = now_ms();
        c.execute(
            "INSERT INTO downloads (url, final_url, file_name, save_dir, category_id, size_bytes, resumable,
                max_connections, etag, last_modified, mime_type, referrer, user_agent, source, description,
                status, added_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'queued', ?16, ?16)",
            params![
                d.url,
                d.final_url,
                d.file_name,
                d.save_dir,
                d.category_id,
                d.size_bytes.map(|v| v as i64),
                d.resumable.map(|b| b as i64),
                d.max_connections.map(|v| v as i64),
                d.etag,
                d.last_modified,
                d.mime_type,
                d.referrer,
                d.user_agent,
                if d.source.is_empty() { "manual" } else { &d.source },
                d.description,
                now
            ],
        )?;
        Ok(c.last_insert_rowid())
    }

    pub fn download(&self, id: i64) -> Result<Download> {
        let c = self.lock();
        c.query_row(&format!("SELECT {DOWNLOAD_COLS} FROM downloads WHERE id = ?1"), [id], download_from_row)
            .optional()?
            .ok_or(Error::NotFound(id))
    }

    pub fn downloads(&self) -> Result<Vec<Download>> {
        let c = self.lock();
        let mut st = c.prepare(&format!("SELECT {DOWNLOAD_COLS} FROM downloads ORDER BY added_at DESC, id DESC"))?;
        let rows = st.query_map([], download_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn set_status(&self, id: i64, status: Status, error: Option<&str>) -> Result<()> {
        let c = self.lock();
        let now = now_ms();
        c.execute(
            "UPDATE downloads SET status = ?2, error_text = ?3, updated_at = ?4,
                started_at = CASE WHEN ?2 = 'connecting' AND started_at IS NULL THEN ?4 ELSE started_at END
             WHERE id = ?1",
            params![id, status.as_str(), error, now],
        )?;
        Ok(())
    }

    /// Store what a fresh probe learned. The file name is kept as chosen at add time.
    pub fn update_probe(
        &self,
        id: i64,
        final_url: &str,
        size: Option<u64>,
        resumable: bool,
        etag: Option<&str>,
        last_modified: Option<&str>,
        mime: Option<&str>,
    ) -> Result<()> {
        let c = self.lock();
        c.execute(
            "UPDATE downloads SET final_url = ?2, size_bytes = ?3, resumable = ?4, etag = ?5,
                last_modified = ?6, mime_type = COALESCE(?7, mime_type), updated_at = ?8 WHERE id = ?1",
            params![id, final_url, size.map(|v| v as i64), resumable as i64, etag, last_modified, mime, now_ms()],
        )?;
        Ok(())
    }

    pub fn set_resumable(&self, id: i64, resumable: bool) -> Result<()> {
        let c = self.lock();
        c.execute("UPDATE downloads SET resumable = ?2, updated_at = ?3 WHERE id = ?1", params![id, resumable as i64, now_ms()])?;
        Ok(())
    }

    pub fn set_temp_path(&self, id: i64, temp: &str) -> Result<()> {
        let c = self.lock();
        c.execute("UPDATE downloads SET temp_path = ?2, updated_at = ?3 WHERE id = ?1", params![id, temp, now_ms()])?;
        Ok(())
    }

    pub fn set_downloaded(&self, id: i64, downloaded: u64) -> Result<()> {
        let c = self.lock();
        c.execute(
            "UPDATE downloads SET downloaded_bytes = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, downloaded as i64, now_ms()],
        )?;
        Ok(())
    }

    pub fn mark_done(&self, id: i64, file_name: &str, size: u64) -> Result<()> {
        let mut c = self.lock();
        let now = now_ms();
        let tx = c.transaction()?;
        tx.execute("DELETE FROM segments WHERE download_id = ?1", [id])?;
        tx.execute(
            "UPDATE downloads SET status = 'done', file_name = ?2, size_bytes = ?3, downloaded_bytes = ?3,
                temp_path = NULL, error_text = NULL, finished_at = ?4, updated_at = ?4 WHERE id = ?1",
            params![id, file_name, size as i64, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_download(&self, id: i64) -> Result<()> {
        let c = self.lock();
        c.execute("DELETE FROM downloads WHERE id = ?1", [id])?;
        Ok(())
    }

    /// After a crash, anything that was mid-download is set back to queued.
    /// Returns those ids so the caller can resume them.
    pub fn recover_interrupted(&self) -> Result<Vec<i64>> {
        let c = self.lock();
        let mut st = c.prepare("SELECT id FROM downloads WHERE status IN ('connecting','downloading') ORDER BY id")?;
        let ids = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
        c.execute(
            "UPDATE downloads SET status = 'queued', updated_at = ?1 WHERE status IN ('connecting','downloading')",
            [now_ms()],
        )?;
        Ok(ids)
    }

    // ---- segments ----

    pub fn segments(&self, download_id: i64) -> Result<Vec<Segment>> {
        let c = self.lock();
        let mut st = c.prepare(
            "SELECT id, download_id, start_byte, end_byte, downloaded_bytes, status FROM segments
             WHERE download_id = ?1 ORDER BY start_byte",
        )?;
        let rows = st.query_map([download_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Replace all segments of a download with fresh, empty ranges.
    pub fn create_segments(&self, download_id: i64, ranges: &[(u64, u64)]) -> Result<Vec<Segment>> {
        let mut c = self.lock();
        let now = now_ms();
        let tx = c.transaction()?;
        tx.execute("DELETE FROM segments WHERE download_id = ?1", [download_id])?;
        let mut out = Vec::with_capacity(ranges.len());
        for (s, e) in ranges {
            tx.execute(
                "INSERT INTO segments (download_id, start_byte, end_byte, downloaded_bytes, status, updated_at)
                 VALUES (?1, ?2, ?3, 0, 'pending', ?4)",
                params![download_id, *s as i64, *e as i64, now],
            )?;
            out.push(Segment {
                id: tx.last_insert_rowid(),
                download_id,
                start: *s,
                end: *e,
                downloaded: 0,
                status: "pending".into(),
            });
        }
        tx.execute("UPDATE downloads SET downloaded_bytes = 0 WHERE id = ?1", [download_id])?;
        tx.commit()?;
        Ok(out)
    }

    pub fn delete_segments(&self, download_id: i64) -> Result<()> {
        let c = self.lock();
        c.execute("DELETE FROM segments WHERE download_id = ?1", [download_id])?;
        Ok(())
    }

    /// Dynamic segmentation, in one transaction: segment `old_id` now ends at `old_end`,
    /// and a new segment covers `new_start..=new_end`. Returns the new segment's id.
    pub fn split_segment(&self, download_id: i64, old_id: i64, old_end: u64, new_start: u64, new_end: u64) -> Result<i64> {
        let mut c = self.lock();
        let now = now_ms();
        let tx = c.transaction()?;
        tx.execute(
            "UPDATE segments SET end_byte = ?2, updated_at = ?3 WHERE id = ?1",
            params![old_id, old_end as i64, now],
        )?;
        tx.execute(
            "INSERT INTO segments (download_id, start_byte, end_byte, downloaded_bytes, status, updated_at)
             VALUES (?1, ?2, ?3, 0, 'active', ?4)",
            params![download_id, new_start as i64, new_end as i64, now],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(id)
    }

    /// Save every segment's progress and the download total, atomically.
    pub fn save_progress(&self, download_id: i64, segs: &[Segment]) -> Result<()> {
        let mut c = self.lock();
        let now = now_ms();
        let tx = c.transaction()?;
        {
            let mut st = tx.prepare_cached(
                "UPDATE segments SET end_byte = ?2, downloaded_bytes = ?3, status = ?4, updated_at = ?5 WHERE id = ?1",
            )?;
            for s in segs {
                st.execute(params![s.id, s.end as i64, s.downloaded as i64, s.status, now])?;
            }
        }
        let total: u64 = segs.iter().map(|s| s.downloaded).sum();
        tx.execute(
            "UPDATE downloads SET downloaded_bytes = ?2, updated_at = ?3 WHERE id = ?1",
            params![download_id, total as i64, now],
        )?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_loads_and_seeds() {
        let db = Db::open_in_memory().unwrap();
        let cats = db.categories().unwrap();
        assert_eq!(cats.len(), 7);
        assert_eq!(db.category_for("movie.MKV").unwrap().unwrap().name, "Video");
        assert_eq!(db.category_for("weird.xyz").unwrap().unwrap().name, "General");
    }

    #[test]
    fn split_and_save() {
        let db = Db::open_in_memory().unwrap();
        let id = db
            .insert_download(&NewDownload { url: "http://x/a".into(), file_name: "a".into(), save_dir: ".".into(), ..Default::default() })
            .unwrap();
        let segs = db.create_segments(id, &[(0, 99), (100, 199)]).unwrap();
        let new_id = db.split_segment(id, segs[1].id, 149, 150, 199).unwrap();
        let mut all = db.segments(id).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[1].end, 149);
        all[0].downloaded = 100;
        db.save_progress(id, &all).unwrap();
        assert_eq!(db.download(id).unwrap().downloaded_bytes, 100);
        assert!(all.iter().any(|s| s.id == new_id && s.start == 150));
        // the CHECK constraints reject a segment that overflows its range
        let bad = db.lock().execute("UPDATE segments SET downloaded_bytes = 1000 WHERE id = ?1", [new_id]);
        assert!(bad.is_err());
    }

    #[test]
    fn recover() {
        let db = Db::open_in_memory().unwrap();
        let id = db
            .insert_download(&NewDownload { url: "http://x/a".into(), file_name: "a".into(), save_dir: ".".into(), ..Default::default() })
            .unwrap();
        db.set_status(id, Status::Downloading, None).unwrap();
        assert_eq!(db.recover_interrupted().unwrap(), vec![id]);
        assert_eq!(db.download(id).unwrap().status, Status::Queued);
    }
}

impl Db {
    /// Tests only: change a download's URL.
    #[doc(hidden)]
    pub fn set_url_for_test(&self, id: i64, url: &str) -> Result<()> {
        self.lock().execute("UPDATE downloads SET url = ?2 WHERE id = ?1", params![id, url])?;
        Ok(())
    }
}

impl Db {
    /// Tests only: run raw SQL (e.g. to fake a changed ETag).
    #[doc(hidden)]
    pub fn exec_for_test(&self, sql: &str) -> Result<()> {
        self.lock().execute_batch(sql)?;
        Ok(())
    }
}
