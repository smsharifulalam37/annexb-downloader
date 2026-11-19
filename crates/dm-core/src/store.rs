//! More database queries: settings, site logins, queues, schedules.

use crate::db::Db;
use crate::error::{Error, Result};
use crate::records::*;
use crate::settings::Settings;
use crate::types::now_ms;
use rusqlite::{OptionalExtension, Row, params};

const SETTINGS_KEY: &str = "app";

fn schedule_from_row(r: &Row, at: usize) -> rusqlite::Result<Option<Schedule>> {
    let id: Option<i64> = r.get(at)?;
    if id.is_none() {
        return Ok(None);
    }
    let days: String = r.get(at + 5)?;
    Ok(Some(Schedule {
        mode: r.get(at + 1)?,
        start_time: r.get(at + 2)?,
        stop_time: r.get(at + 3)?,
        run_date: r.get(at + 4)?,
        days_of_week: serde_json::from_str(&days).unwrap_or_default(),
        repeat_minutes: r.get::<_, Option<i64>>(at + 6)?.map(|v| v as u32),
        when_done: r.get(at + 7)?,
        program_path: r.get(at + 8)?,
        keep_awake: r.get::<_, i64>(at + 9)? != 0,
        last_run_at: r.get(at + 10)?,
    }))
}

impl Db {
    // ---- settings

    pub fn load_settings(&self) -> Result<Settings> {
        let c = self.lock();
        let v: Option<String> = c.query_row("SELECT value FROM settings WHERE key = ?1", [SETTINGS_KEY], |r| r.get(0)).optional()?;
        Ok(v.and_then(|s| serde_json::from_str::<Settings>(&s).ok()).unwrap_or_default().clamp())
    }

    pub fn save_settings(&self, s: &Settings) -> Result<()> {
        let c = self.lock();
        let json = serde_json::to_string(s).map_err(|e| Error::Other(e.to_string()))?;
        c.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![SETTINGS_KEY, json, now_ms()],
        )?;
        Ok(())
    }

    // ---- per-download changes

    pub fn set_url(&self, id: i64, url: &str, final_url: Option<&str>) -> Result<()> {
        let c = self.lock();
        c.execute(
            "UPDATE downloads SET url = ?2, final_url = ?3, error_text = NULL, updated_at = ?4 WHERE id = ?1",
            params![id, url, final_url, now_ms()],
        )?;
        Ok(())
    }

    pub fn set_speed_limit(&self, id: i64, bps: Option<u64>) -> Result<()> {
        let c = self.lock();
        c.execute("UPDATE downloads SET speed_limit_bps = ?2, updated_at = ?3 WHERE id = ?1", params![id, bps.map(|v| v as i64), now_ms()])?;
        Ok(())
    }

    pub fn speed_limit_of(&self, id: i64) -> Result<Option<u64>> {
        let c = self.lock();
        Ok(c.query_row("SELECT speed_limit_bps FROM downloads WHERE id = ?1", [id], |r| r.get::<_, Option<i64>>(0))?.map(|v| v as u64))
    }

    // ---- site logins

    pub fn site_logins(&self) -> Result<Vec<SiteLogin>> {
        let c = self.lock();
        let mut st = c.prepare("SELECT id, url_pattern, username, credential_key FROM site_logins ORDER BY url_pattern")?;
        let rows = st
            .query_map([], |r| Ok(SiteLogin { id: r.get(0)?, url_pattern: r.get(1)?, username: r.get(2)?, credential_key: r.get(3)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Insert or update by pattern. The credential key is stable for a pattern.
    pub fn upsert_site_login(&self, url_pattern: &str, username: &str) -> Result<SiteLogin> {
        let c = self.lock();
        let now = now_ms();
        let pattern = url_pattern.trim();
        let key = format!("site:{pattern}");
        c.execute(
            "INSERT INTO site_logins (url_pattern, username, credential_key, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(url_pattern) DO UPDATE SET username = excluded.username, updated_at = excluded.updated_at",
            params![pattern, username, key, now],
        )?;
        let id: i64 = c.query_row("SELECT id FROM site_logins WHERE url_pattern = ?1", [pattern], |r| r.get(0))?;
        Ok(SiteLogin { id, url_pattern: pattern.into(), username: username.into(), credential_key: key })
    }

    /// Returns the credential key so the caller can delete the password too.
    pub fn delete_site_login(&self, id: i64) -> Result<Option<String>> {
        let c = self.lock();
        let key: Option<String> = c.query_row("SELECT credential_key FROM site_logins WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        c.execute("DELETE FROM site_logins WHERE id = ?1", [id])?;
        Ok(key)
    }

    // ---- queues

    pub fn queues(&self) -> Result<Vec<Queue>> {
        let c = self.lock();
        let mut st = c.prepare(
            "SELECT q.id, q.name, q.kind, q.files_at_once, q.max_retries, q.retry_delay_s, q.is_running,
                    s.id, s.mode, s.start_time, s.stop_time, s.run_date, s.days_of_week, s.repeat_minutes,
                    s.when_done, s.program_path, s.keep_awake, s.last_run_at
             FROM queues q LEFT JOIN schedules s ON s.id = q.schedule_id
             ORDER BY CASE q.kind WHEN 'main' THEN 0 WHEN 'sync' THEN 1 ELSE 2 END, q.name",
        )?;
        let mut qs = st
            .query_map([], |r| {
                Ok(Queue {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    files_at_once: r.get::<_, i64>(3)? as u32,
                    max_retries: r.get::<_, Option<i64>>(4)?.map(|v| v as u32),
                    retry_delay_s: r.get::<_, i64>(5)? as u32,
                    is_running: r.get::<_, i64>(6)? != 0,
                    schedule: schedule_from_row(r, 7)?,
                    item_ids: vec![],
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut items = c.prepare("SELECT download_id FROM queue_items WHERE queue_id = ?1 ORDER BY position, download_id")?;
        for q in &mut qs {
            q.item_ids = items.query_map([q.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
        }
        Ok(qs)
    }

    pub fn queue(&self, id: i64) -> Result<Queue> {
        self.queues()?.into_iter().find(|q| q.id == id).ok_or_else(|| Error::Other(format!("queue {id} not found")))
    }

    pub fn create_queue(&self, name: &str) -> Result<i64> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Other("give the queue a name".into()));
        }
        let c = self.lock();
        let now = now_ms();
        c.execute("INSERT INTO queues (name, kind, created_at, updated_at) VALUES (?1, 'custom', ?2, ?2)", params![name, now])
            .map_err(|e| match e {
                rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => {
                    Error::Other(format!("there's already a queue called \"{name}\""))
                }
                e => e.into(),
            })?;
        Ok(c.last_insert_rowid())
    }

    pub fn update_queue(&self, id: i64, p: &QueuePatch) -> Result<()> {
        let c = self.lock();
        let now = now_ms();
        if let Some(n) = &p.name {
            c.execute("UPDATE queues SET name = ?2, updated_at = ?3 WHERE id = ?1 AND kind = 'custom'", params![id, n.trim(), now])?;
        }
        if let Some(n) = p.files_at_once {
            c.execute("UPDATE queues SET files_at_once = ?2, updated_at = ?3 WHERE id = ?1", params![id, n.clamp(1, 20) as i64, now])?;
        }
        if let Some(m) = p.max_retries {
            c.execute("UPDATE queues SET max_retries = ?2, updated_at = ?3 WHERE id = ?1", params![id, m.map(|v| v as i64), now])?;
        }
        if let Some(d) = p.retry_delay_s {
            c.execute("UPDATE queues SET retry_delay_s = ?2, updated_at = ?3 WHERE id = ?1", params![id, d.max(1) as i64, now])?;
        }
        Ok(())
    }

    /// Custom queues only; the main and sync queues always exist.
    pub fn delete_queue(&self, id: i64) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let sched: Option<i64> =
            tx.query_row("SELECT schedule_id FROM queues WHERE id = ?1 AND kind = 'custom'", [id], |r| r.get(0)).optional()?.flatten();
        let n = tx.execute("DELETE FROM queues WHERE id = ?1 AND kind = 'custom'", [id])?;
        if n == 0 {
            return Err(Error::Other("the main and sync queues can't be deleted".into()));
        }
        if let Some(s) = sched {
            tx.execute("DELETE FROM schedules WHERE id = ?1", [s])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn set_queue_running(&self, id: i64, running: bool) -> Result<()> {
        let c = self.lock();
        c.execute("UPDATE queues SET is_running = ?2, updated_at = ?3 WHERE id = ?1", params![id, running as i64, now_ms()])?;
        Ok(())
    }

    /// Move downloads into a queue (out of any other), at the end, in the given order.
    pub fn queue_add(&self, queue_id: i64, ids: &[i64]) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let mut pos: i64 = tx.query_row("SELECT COALESCE(max(position), 0) FROM queue_items WHERE queue_id = ?1", [queue_id], |r| r.get(0))?;
        for id in ids {
            pos += 1;
            tx.execute("DELETE FROM queue_items WHERE download_id = ?1", [id])?;
            tx.execute("INSERT INTO queue_items (queue_id, download_id, position) VALUES (?1, ?2, ?3)", params![queue_id, id, pos])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn queue_remove(&self, ids: &[i64]) -> Result<()> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM queue_items WHERE download_id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Put these ids first, in this order; the rest keep their order after them.
    pub fn queue_reorder(&self, queue_id: i64, ordered: &[i64]) -> Result<()> {
        let current = self.queue(queue_id)?.item_ids;
        let mut all: Vec<i64> = ordered.iter().copied().filter(|i| current.contains(i)).collect();
        all.extend(current.into_iter().filter(|i| !ordered.contains(i)));
        let mut c = self.lock();
        let tx = c.transaction()?;
        for (n, id) in all.iter().enumerate() {
            tx.execute("UPDATE queue_items SET position = ?3 WHERE queue_id = ?1 AND download_id = ?2", params![queue_id, id, n as i64 + 1])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn queue_of(&self, download_id: i64) -> Result<Option<i64>> {
        let c = self.lock();
        Ok(c.query_row("SELECT queue_id FROM queue_items WHERE download_id = ?1", [download_id], |r| r.get(0)).optional()?)
    }

    /// Replace a queue's schedule. None removes it.
    pub fn set_schedule(&self, queue_id: i64, s: Option<&Schedule>) -> Result<()> {
        let mut c = self.lock();
        let now = now_ms();
        let tx = c.transaction()?;
        let old: Option<i64> = tx.query_row("SELECT schedule_id FROM queues WHERE id = ?1", [queue_id], |r| r.get(0))?;
        tx.execute("UPDATE queues SET schedule_id = NULL WHERE id = ?1", [queue_id])?;
        if let Some(o) = old {
            tx.execute("DELETE FROM schedules WHERE id = ?1", [o])?;
        }
        if let Some(s) = s {
            tx.execute(
                "INSERT INTO schedules (mode, start_time, stop_time, run_date, days_of_week, repeat_minutes, when_done,
                    program_path, keep_awake, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                params![
                    s.mode,
                    s.start_time,
                    s.stop_time,
                    s.run_date,
                    serde_json::to_string(&s.days_of_week).unwrap_or_else(|_| "[]".into()),
                    s.repeat_minutes.map(|v| v as i64),
                    s.when_done,
                    s.program_path,
                    s.keep_awake as i64,
                    now
                ],
            )?;
            let sid = tx.last_insert_rowid();
            tx.execute("UPDATE queues SET schedule_id = ?2 WHERE id = ?1", params![queue_id, sid])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Options > Save to / File types: a category's folder (None = default) and extensions.
    pub fn update_category(&self, id: i64, save_dir: Option<&str>, extensions: &[String]) -> Result<()> {
        let exts: Vec<String> = extensions
            .iter()
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .collect();
        let c = self.lock();
        c.execute(
            "UPDATE categories SET save_dir = ?2, extensions = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, save_dir.map(str::trim).filter(|d| !d.is_empty()), serde_json::to_string(&exts).unwrap_or_else(|_| "[]".into()), now_ms()],
        )?;
        Ok(())
    }

    pub fn mark_schedule_ran(&self, queue_id: i64, at_ms: i64) -> Result<()> {
        let c = self.lock();
        c.execute(
            "UPDATE schedules SET last_run_at = ?2, updated_at = ?2 WHERE id = (SELECT schedule_id FROM queues WHERE id = ?1)",
            params![queue_id, at_ms],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::db::{Db, NewDownload};
    use crate::records::*;
    use crate::settings::Settings;

    fn add(db: &Db, n: &str) -> i64 {
        db.insert_download(&NewDownload { url: format!("http://x/{n}"), file_name: n.into(), save_dir: ".".into(), ..Default::default() }).unwrap()
    }

    #[test]
    fn settings_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.load_settings().unwrap(), Settings::default());
        let s = Settings { max_connections: 99, theme: "dark".into(), ..Default::default() };
        db.save_settings(&s).unwrap();
        let back = db.load_settings().unwrap();
        assert_eq!(back.max_connections, 32, "clamped");
        assert_eq!(back.theme, "dark");
    }

    #[test]
    fn queues_and_schedules() {
        let db = Db::open_in_memory().unwrap();
        let qs = db.queues().unwrap();
        assert_eq!(qs.iter().map(|q| q.kind.as_str()).collect::<Vec<_>>(), ["main", "sync"]);
        let night = db.create_queue("Night").unwrap();
        assert!(db.create_queue("Night").is_err());
        let (a, b, c) = (add(&db, "a"), add(&db, "b"), add(&db, "c"));
        db.queue_add(qs[0].id, &[a, b]).unwrap();
        db.queue_add(night, &[c, a]).unwrap(); // a moves to Night
        assert_eq!(db.queue(qs[0].id).unwrap().item_ids, vec![b]);
        assert_eq!(db.queue(night).unwrap().item_ids, vec![c, a]);
        db.queue_reorder(night, &[a]).unwrap();
        assert_eq!(db.queue(night).unwrap().item_ids, vec![a, c]);
        let s = Schedule { start_time: Some("02:00".into()), stop_time: Some("07:00".into()), days_of_week: vec![1, 2], ..Default::default() };
        db.set_schedule(night, Some(&s)).unwrap();
        assert_eq!(db.queue(night).unwrap().schedule.unwrap().start_time.as_deref(), Some("02:00"));
        db.update_queue(night, &QueuePatch { files_at_once: Some(3), max_retries: Some(None), ..Default::default() }).unwrap();
        let q = db.queue(night).unwrap();
        assert_eq!((q.files_at_once, q.max_retries), (3, None));
        assert!(db.delete_queue(qs[0].id).is_err(), "main can't be deleted");
        db.delete_queue(night).unwrap();
        assert_eq!(db.queue_of(a).unwrap(), None);
    }

    #[test]
    fn login_matching() {
        let l = |p: &str| SiteLogin { id: 1, url_pattern: p.into(), username: "u".into(), credential_key: "k".into() };
        assert!(l("https://files.example.com/*").matches("https://files.example.com/a/b.zip"));
        assert!(!l("https://files.example.com/*").matches("https://other.example.com/a.zip"));
        assert!(l("*.example.com").matches("https://cdn.example.com/a.zip"));
        assert!(l("example.com").matches("http://example.com:8080/x"));
    }
}
