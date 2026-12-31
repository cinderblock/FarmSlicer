//! Per-slot manual specialty spool overrides (src/specialty.rs).

use rusqlite::{Connection, OptionalExtension, params};

use super::Db;

pub use farmslicer_core::specialty::TraySpecialty;

pub(super) fn migrate(conn: &Connection) {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS tray_specialty (
            printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
            slot INTEGER NOT NULL,
            specialty INTEGER NOT NULL, -- 1 = marked specialty, 0 = explicitly overridden to ordinary
            note TEXT NOT NULL DEFAULT '',
            spool_key TEXT NOT NULL DEFAULT '',
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (printer_id, slot)
        );",
    )
    .expect("failed to create tray_specialty");
    if conn.prepare("SELECT allow_specialty FROM prints LIMIT 0").is_err() {
        conn.execute_batch("ALTER TABLE prints ADD COLUMN allow_specialty INTEGER NOT NULL DEFAULT 0;")
            .ok();
    }
}

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<TraySpecialty> {
    Ok(TraySpecialty {
        printer_id: r.get(0)?,
        slot: r.get(1)?,
        specialty: r.get::<_, i64>(2)? != 0,
        note: r.get(3)?,
        spool_key: r.get(4)?,
        updated_by: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

impl Db {
    pub fn list_tray_specialties(&self, printer_id: &str) -> Vec<TraySpecialty> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT printer_id, slot, specialty, note, spool_key, updated_by, updated_at
                 FROM tray_specialty WHERE printer_id = ?1 ORDER BY slot",
            )
            .unwrap();
        stmt.query_map(params![printer_id], from_row)
            .unwrap()
            .filter_map(|r| r.ok())
            .collect()
    }

    pub fn get_tray_specialty(&self, printer_id: &str, slot: i64) -> Option<TraySpecialty> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT printer_id, slot, specialty, note, spool_key, updated_by, updated_at
             FROM tray_specialty WHERE printer_id = ?1 AND slot = ?2",
            params![printer_id, slot],
            from_row,
        )
        .optional()
        .unwrap()
    }

    pub fn set_tray_specialty(
        &self,
        printer_id: &str,
        slot: i64,
        specialty: bool,
        note: &str,
        spool_key: &str,
        updated_by: Option<&str>,
    ) -> TraySpecialty {
        {
            let conn = self.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO tray_specialty (printer_id, slot, specialty, note, spool_key, updated_by, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))
                 ON CONFLICT(printer_id, slot) DO UPDATE SET
                    specialty = excluded.specialty,
                    note = excluded.note,
                    spool_key = excluded.spool_key,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at",
                params![printer_id, slot, i64::from(specialty), note, spool_key, updated_by],
            )
            .unwrap();
        }
        self.get_tray_specialty(printer_id, slot)
            .expect("tray_specialty just upserted")
    }

    pub fn clear_tray_specialty(&self, printer_id: &str, slot: i64) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM tray_specialty WHERE printer_id = ?1 AND slot = ?2",
            params![printer_id, slot],
        )
        .unwrap()
            > 0
    }
}
