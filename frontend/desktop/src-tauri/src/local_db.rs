//! Local SQLite store owned by the runtime (docs/DATABASE_SCHEMA.md, "Local schema").
//!
//! Migrations are forward-only and each runs in its own transaction. Before
//! migrating a database that already has user data, a consistent snapshot is
//! written next to it with `VACUUM INTO`, so a failed upgrade never destroys data.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("filesystem error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid JSON value: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid setting key {0:?}: use 1-128 chars of a-z, 0-9, '.', '_' or '-'")]
    InvalidKey(String),
    #[error("setting value is too large ({0} bytes, max {MAX_VALUE_BYTES})")]
    ValueTooLarge(usize),
}

pub type Migration = (i64, &'static str);

/// Append-only. Never edit a released migration; add a new one.
pub const MIGRATIONS: &[Migration] = &[
    (
        1,
        "CREATE TABLE settings (
             key        TEXT PRIMARY KEY,
             value      TEXT NOT NULL,
             updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         );
         CREATE TABLE recent_workspaces (
             path      TEXT PRIMARY KEY,
             label     TEXT NOT NULL,
             opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         );",
    ),
    (
        2,
        "CREATE TABLE studio_checkpoints (
             id          TEXT PRIMARY KEY,
             at          INTEGER NOT NULL,
             workspace   TEXT NOT NULL,
             kind        TEXT NOT NULL,
             target      TEXT NOT NULL,
             status      TEXT NOT NULL,
             before_text TEXT,
             after_text  TEXT,
             detail      TEXT
         );
         CREATE INDEX studio_checkpoints_at_idx ON studio_checkpoints(at DESC);",
    ),
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudioCheckpoint {
    pub id: String,
    pub at: i64,
    pub workspace: String,
    pub kind: String,
    pub target: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

pub const MAX_VALUE_BYTES: usize = 64 * 1024;

pub struct LocalDb {
    conn: Connection,
    path: PathBuf,
}

impl LocalDb {
    pub fn open(path: &Path) -> Result<Self, DbError> {
        Self::open_with(path, MIGRATIONS)
    }

    pub(crate) fn open_with(path: &Path, migrations: &[Migration]) -> Result<Self, DbError> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 3000;
             PRAGMA synchronous = NORMAL;",
        )?;
        let mut db = Self { conn, path: path.to_path_buf() };
        db.migrate(migrations)?;
        Ok(db)
    }

    pub fn schema_version(&self) -> Result<i64, DbError> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
    }

    fn migrate(&mut self, migrations: &[Migration]) -> Result<(), DbError> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                 version    INTEGER PRIMARY KEY,
                 applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             );",
        )?;
        let current = self.schema_version()?;
        let pending: Vec<&Migration> = migrations.iter().filter(|(v, _)| *v > current).collect();
        if pending.is_empty() {
            return Ok(());
        }
        if current > 0 {
            self.backup()?;
        }
        for (version, sql) in pending {
            let tx = self.conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.execute("INSERT INTO schema_migrations (version) VALUES (?1)", params![version])?;
            tx.commit()?;
        }
        Ok(())
    }

    /// Consistent snapshot (includes WAL contents) at `<db>.bak`, replacing any previous backup.
    fn backup(&self) -> Result<PathBuf, DbError> {
        let target = self.path.with_extension("db.bak");
        if target.exists() {
            std::fs::remove_file(&target)?;
        }
        self.conn
            .execute("VACUUM INTO ?1", params![target.to_string_lossy()])?;
        Ok(target)
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<serde_json::Value>, DbError> {
        validate_key(key)?;
        let raw: Option<String> = self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
            .optional()?;
        raw.map(|s| serde_json::from_str(&s).map_err(DbError::from)).transpose()
    }

    pub fn set_setting(&self, key: &str, value: &serde_json::Value) -> Result<(), DbError> {
        validate_key(key)?;
        let encoded = serde_json::to_string(value)?;
        if encoded.len() > MAX_VALUE_BYTES {
            return Err(DbError::ValueTooLarge(encoded.len()));
        }
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            params![key, encoded],
        )?;
        Ok(())
    }

    pub fn list_checkpoints(&self, limit: usize) -> Result<Vec<StudioCheckpoint>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, at, workspace, kind, target, status, before_text, after_text, detail
             FROM studio_checkpoints
             ORDER BY at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |r| {
            Ok(StudioCheckpoint {
                id: r.get(0)?,
                at: r.get(1)?,
                workspace: r.get(2)?,
                kind: r.get(3)?,
                target: r.get(4)?,
                status: r.get(5)?,
                before: r.get(6)?,
                after: r.get(7)?,
                detail: r.get(8)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }

    pub fn save_checkpoint(&self, cp: &StudioCheckpoint) -> Result<(), DbError> {
        self.conn.execute(
            "INSERT INTO studio_checkpoints (id, at, workspace, kind, target, status, before_text, after_text, detail)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET status = excluded.status, detail = excluded.detail",
            params![cp.id, cp.at, cp.workspace, cp.kind, cp.target, cp.status, cp.before, cp.after, cp.detail],
        )?;
        // Keep history bounded to 300 most recent checkpoints.
        self.conn.execute(
            "DELETE FROM studio_checkpoints WHERE id NOT IN (SELECT id FROM studio_checkpoints ORDER BY at DESC LIMIT 300)",
            [],
        )?;
        Ok(())
    }

    pub fn set_checkpoint_status(&self, id: &str, status: &str) -> Result<(), DbError> {
        self.conn.execute("UPDATE studio_checkpoints SET status = ?2 WHERE id = ?1", params![id, status])?;
        Ok(())
    }
}

fn validate_key(key: &str) -> Result<(), DbError> {
    let ok = (1..=128).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'));
    if ok {
        Ok(())
    } else {
        Err(DbError::InvalidKey(key.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_db() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("local.db");
        (dir, path)
    }

    #[test]
    fn creates_schema_and_reports_version() {
        let (_d, path) = temp_db();
        let db = LocalDb::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len() as i64);
        assert!(path.exists());
    }

    #[test]
    fn reopening_is_idempotent() {
        let (_d, path) = temp_db();
        drop(LocalDb::open(&path).unwrap());
        let db = LocalDb::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len() as i64);
        assert!(!path.with_extension("db.bak").exists(), "no backup when nothing migrates");
    }

    #[test]
    fn checkpoints_persist_and_update_status() {
        let (_d, path) = temp_db();
        {
            let db = LocalDb::open(&path).unwrap();
            db.save_checkpoint(&StudioCheckpoint {
                id: "cp_1".into(),
                at: 1000,
                workspace: "demo".into(),
                kind: "apply".into(),
                target: "src/app.ts".into(),
                status: "applied".into(),
                before: Some("old".into()),
                after: Some("new".into()),
                detail: None,
            })
            .unwrap();
        }
        let db = LocalDb::open(&path).unwrap();
        let items = db.list_checkpoints(10).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].before.as_deref(), Some("old"));
        db.set_checkpoint_status("cp_1", "undone").unwrap();
        assert_eq!(db.list_checkpoints(10).unwrap()[0].status, "undone");
    }

    #[test]
    fn settings_round_trip_and_upsert() {
        let (_d, path) = temp_db();
        let db = LocalDb::open(&path).unwrap();
        assert_eq!(db.get_setting("ui.theme").unwrap(), None);
        db.set_setting("ui.theme", &json!("dark")).unwrap();
        db.set_setting("ui.theme", &json!({"mode": "light"})).unwrap();
        assert_eq!(db.get_setting("ui.theme").unwrap(), Some(json!({"mode": "light"})));
    }

    #[test]
    fn rejects_bad_keys_and_oversized_values() {
        let (_d, path) = temp_db();
        let db = LocalDb::open(&path).unwrap();
        for key in ["", "UPPER", "../etc", "a b", &"x".repeat(129)] {
            assert!(matches!(db.get_setting(key), Err(DbError::InvalidKey(_))), "{key:?}");
        }
        let big = json!("x".repeat(MAX_VALUE_BYTES + 1));
        assert!(matches!(db.set_setting("big", &big), Err(DbError::ValueTooLarge(_))));
    }

    #[test]
    fn backs_up_existing_data_before_new_migration() {
        let (_d, path) = temp_db();
        {
            let db = LocalDb::open(&path).unwrap();
            db.set_setting("keep.me", &json!(42)).unwrap();
        }
        let next: &[Migration] = &[MIGRATIONS[0], MIGRATIONS[1], (3, "CREATE TABLE extra (id INTEGER PRIMARY KEY);")];
        let db = LocalDb::open_with(&path, next).unwrap();
        assert_eq!(db.schema_version().unwrap(), 3);

        let backup = path.with_extension("db.bak");
        assert!(backup.exists());
        let snapshot = Connection::open(&backup).unwrap();
        let v: String = snapshot
            .query_row("SELECT value FROM settings WHERE key = 'keep.me'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, "42");
    }

    #[test]
    fn failed_migration_rolls_back_and_keeps_data() {
        let (_d, path) = temp_db();
        {
            let db = LocalDb::open(&path).unwrap();
            db.set_setting("keep.me", &json!(true)).unwrap();
        }
        let broken: &[Migration] = &[MIGRATIONS[0], MIGRATIONS[1], (3, "CREATE TABLE ok_part (id INTEGER); NOT VALID SQL;")];
        assert!(LocalDb::open_with(&path, broken).is_err());

        let db = LocalDb::open(&path).unwrap();
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len() as i64, "version must not advance");
        assert_eq!(db.get_setting("keep.me").unwrap(), Some(json!(true)));
        let partial: Option<String> = db
            .conn
            .query_row("SELECT name FROM sqlite_master WHERE name = 'ok_part'", [], |r| r.get(0))
            .optional()
            .unwrap();
        assert_eq!(partial, None, "partial migration must be rolled back");
    }
}
