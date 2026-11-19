-- Schema for the download manager (SQLite, one local file per Windows user).
-- Location: %APPDATA%\<app>\data.db
-- Open with: PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;
--
-- Conventions
--   ids        INTEGER PRIMARY KEY (local single-user database, no sync, so no UUIDs)
--   times      INTEGER, Unix milliseconds, UTC. Except schedule times, which are
--              local wall-clock times on purpose (see schedules).
--   bytes      INTEGER (64-bit in SQLite, fine for files over 4 GB)
--   booleans   INTEGER 0/1 with CHECK
--   secrets    never in this file: site passwords live in Windows Credential Manager,
--              under the key in site_logins.credential_key
-- Access: one OS user, one database under their profile. No row-level rules needed;
-- the only outside caller is the native messaging host, which goes through the
-- app's commands, never straight to the database.

CREATE TABLE categories (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL UNIQUE,
  extensions       TEXT    NOT NULL DEFAULT '[]',   -- JSON array, e.g. ["zip","rar","7z"]
  save_dir         TEXT,                              -- NULL = default dir + category name
  is_builtin       INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0,1)),
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE site_logins (
  id               INTEGER PRIMARY KEY,
  url_pattern      TEXT    NOT NULL UNIQUE,         -- e.g. https://files.example.com/*
  username         TEXT    NOT NULL,
  credential_key   TEXT    NOT NULL UNIQUE,         -- Windows Credential Manager target name
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE downloads (
  id               INTEGER PRIMARY KEY,
  url              TEXT    NOT NULL,                -- what the user or browser gave us
  final_url        TEXT,                            -- after redirects; may expire (signed URLs)
  file_name        TEXT    NOT NULL,
  save_dir         TEXT    NOT NULL,
  temp_path        TEXT,                            -- the .part file while downloading
  category_id      INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  size_bytes       INTEGER,                         -- NULL when the server sends no length
  downloaded_bytes INTEGER NOT NULL DEFAULT 0,
  status           TEXT    NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','connecting','downloading','paused','error','done')),
  resumable        INTEGER CHECK (resumable IN (0,1)),   -- NULL = not known yet
  max_connections  INTEGER CHECK (max_connections BETWEEN 1 AND 32), -- NULL = global setting
  speed_limit_bps  INTEGER CHECK (speed_limit_bps > 0),              -- NULL = no per-file limit
  etag             TEXT,
  last_modified    TEXT,
  mime_type        TEXT,
  referrer         TEXT,
  user_agent       TEXT,
  site_login_id    INTEGER REFERENCES site_logins(id) ON DELETE SET NULL,
  source           TEXT    NOT NULL DEFAULT 'manual'
    CHECK (source IN ('browser','manual','clipboard','batch','grabber','cli')),
  description      TEXT,
  error_text       TEXT,
  retry_count      INTEGER NOT NULL DEFAULT 0,
  added_at         INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER,
  updated_at       INTEGER NOT NULL,
  CONSTRAINT progress_fits CHECK (size_bytes IS NULL OR downloaded_bytes <= size_bytes)
);
-- Cookies are NOT stored: the extension sends them per request and the engine keeps
-- them in memory only. If a resume needs fresh cookies, the user re-catches from the browser.

CREATE INDEX downloads_status      ON downloads (status);
CREATE INDEX downloads_category    ON downloads (category_id, added_at DESC);
CREATE INDEX downloads_added       ON downloads (added_at DESC);
CREATE INDEX downloads_site_login  ON downloads (site_login_id);
CREATE INDEX downloads_url         ON downloads (url);   -- duplicate detection on catch

-- One row per byte range. The engine updates downloaded_bytes every ~2 s and on pause,
-- which is what makes resume-after-crash work. Dynamic segmentation = shrink the
-- end_byte of the biggest unfinished segment and insert a new row for its second half,
-- in one transaction.
CREATE TABLE segments (
  id               INTEGER PRIMARY KEY,
  download_id      INTEGER NOT NULL REFERENCES downloads(id) ON DELETE CASCADE,
  start_byte       INTEGER NOT NULL CHECK (start_byte >= 0),
  end_byte         INTEGER NOT NULL,                -- inclusive, as in HTTP Range
  downloaded_bytes INTEGER NOT NULL DEFAULT 0,
  status           TEXT    NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','done','error')),
  updated_at       INTEGER NOT NULL,
  CONSTRAINT range_ok    CHECK (end_byte >= start_byte),
  CONSTRAINT within_range CHECK (downloaded_bytes <= end_byte - start_byte + 1)
);
CREATE INDEX segments_download ON segments (download_id, start_byte);
-- Overlap between segments of one download is prevented in the engine (splits happen
-- under a per-download lock), and checked by a test, since SQLite has no exclusion constraints.

CREATE TABLE schedules (
  id               INTEGER PRIMARY KEY,
  mode             TEXT    NOT NULL DEFAULT 'once' CHECK (mode IN ('once','periodic')),
  start_time       TEXT,                            -- local 'HH:MM', NULL = start manually
  stop_time        TEXT,                            -- local 'HH:MM', NULL = run until empty
  run_date         TEXT,                            -- local 'YYYY-MM-DD' for mode = once
  days_of_week     TEXT    NOT NULL DEFAULT '[]',   -- JSON, 1 = Monday ... 7 = Sunday
  repeat_minutes   INTEGER CHECK (repeat_minutes > 0), -- periodic sync interval
  when_done        TEXT    NOT NULL DEFAULT 'nothing'
    CHECK (when_done IN ('nothing','exit','sleep','hibernate','shutdown','run_program')),
  program_path     TEXT,
  keep_awake       INTEGER NOT NULL DEFAULT 1 CHECK (keep_awake IN (0,1)),
  last_run_at      INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CONSTRAINT program_needed CHECK (when_done <> 'run_program' OR program_path IS NOT NULL)
);

CREATE TABLE queues (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL UNIQUE,
  kind             TEXT    NOT NULL DEFAULT 'custom' CHECK (kind IN ('main','sync','custom')),
  files_at_once    INTEGER NOT NULL DEFAULT 1 CHECK (files_at_once BETWEEN 1 AND 20),
  max_retries      INTEGER CHECK (max_retries >= 0),   -- NULL = keep retrying
  retry_delay_s    INTEGER NOT NULL DEFAULT 30 CHECK (retry_delay_s > 0),
  schedule_id      INTEGER UNIQUE REFERENCES schedules(id) ON DELETE SET NULL,
  is_running       INTEGER NOT NULL DEFAULT 0 CHECK (is_running IN (0,1)),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX queues_schedule ON queues (schedule_id);

-- A download is in at most one queue (as in the original's single Q column).
CREATE TABLE queue_items (
  queue_id         INTEGER NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  download_id      INTEGER NOT NULL UNIQUE REFERENCES downloads(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  PRIMARY KEY (queue_id, download_id)
);
CREATE INDEX queue_items_order ON queue_items (queue_id, position);

CREATE TABLE catch_rules (
  id               INTEGER PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('extension','site_ignore')),
  pattern          TEXT    NOT NULL,                -- 'zip' or '*.example.com'
  created_at       INTEGER NOT NULL,
  UNIQUE (kind, pattern)
);

CREATE TABLE grabber_projects (
  id                 INTEGER PRIMARY KEY,
  name               TEXT    NOT NULL UNIQUE,
  start_url          TEXT    NOT NULL,
  save_mode          TEXT    NOT NULL DEFAULT 'by_category'
    CHECK (save_mode IN ('by_category','folder','folder_keep_paths')),
  save_dir           TEXT,
  local_links        INTEGER NOT NULL DEFAULT 0 CHECK (local_links IN (0,1)),
  depth_this_site    INTEGER NOT NULL DEFAULT 1 CHECK (depth_this_site BETWEEN 0 AND 10),
  depth_other_sites  INTEGER NOT NULL DEFAULT 0 CHECK (depth_other_sites BETWEEN 0 AND 3),
  same_domain_only   INTEGER NOT NULL DEFAULT 1 CHECK (same_domain_only IN (0,1)),
  include_patterns   TEXT    NOT NULL DEFAULT '[]',
  exclude_patterns   TEXT    NOT NULL DEFAULT '[]',
  file_filters       TEXT    NOT NULL DEFAULT '[]',  -- e.g. ["*.pdf","*.jpg"]
  min_size_bytes     INTEGER,
  max_size_bytes     INTEGER,
  max_pages          INTEGER NOT NULL DEFAULT 500 CHECK (max_pages BETWEEN 1 AND 10000),
  site_login_id      INTEGER REFERENCES site_logins(id) ON DELETE SET NULL,
  schedule_id        INTEGER UNIQUE REFERENCES schedules(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX grabber_login    ON grabber_projects (site_login_id);
CREATE INDEX grabber_schedule ON grabber_projects (schedule_id);

-- Key/value settings, values as JSON. Keys and defaults are in the engine's settings.rs
-- (max_connections=8, global_speed_limit_bps=null, default_save_dir, temp_dir,
--  clipboard_monitor=true, start_with_windows=true, show_catch_prompt=true,
--  show_done_dialog=true, theme='system', proxy={mode:'system'}, ...).
CREATE TABLE settings (
  key              TEXT PRIMARY KEY,
  value            TEXT NOT NULL,
  updated_at       INTEGER NOT NULL
);

-- Per-server connection caps (Options > Connection > exceptions).
-- Stored as the settings key 'server_limits': [{"host":"*.example.com","max":2}]

CREATE TABLE schema_version (version INTEGER NOT NULL);
INSERT INTO schema_version VALUES (1);
