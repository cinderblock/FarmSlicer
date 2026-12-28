//! Filament inventory: what can be bought, whose stock holds how much, the
//! spools known one by one, every change to them, and refill orders. The
//! rules are in src/inventory.rs (`plans/filament-inventory.md`).
//!
//! Amounts are grams. `spool_log` is the ledger: signed changes, in grams on
//! hand and in unopened spools. What the farm used is the log's `print` and
//! `reading` rows.

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;

use super::Db;

pub(super) fn migrate(conn: &Connection) {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS filaments (
            id TEXT PRIMARY KEY,
            brand TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL,
            material TEXT NOT NULL,
            color_name TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '',        -- #RRGGBB
            filament_id TEXT NOT NULL DEFAULT '',  -- as profiles name it (GFA00)
            net_g REAL NOT NULL DEFAULT 1000,
            supplier TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '',
            sku TEXT NOT NULL DEFAULT '',
            price REAL,                            -- per spool
            reorder INTEGER NOT NULL DEFAULT 1,
            archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS filament_stocks (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS stock_managers (
            stock_id TEXT NOT NULL REFERENCES filament_stocks(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (stock_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS stock_printers (
            printer_id TEXT PRIMARY KEY REFERENCES printers(id) ON DELETE CASCADE,
            stock_id TEXT NOT NULL REFERENCES filament_stocks(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS stock_levels (
            stock_id TEXT NOT NULL REFERENCES filament_stocks(id) ON DELETE CASCADE,
            filament_id TEXT NOT NULL REFERENCES filaments(id) ON DELETE CASCADE,
            unopened INTEGER NOT NULL DEFAULT 0,
            min_spools REAL,
            target_spools REAL,
            PRIMARY KEY (stock_id, filament_id)
        );
        CREATE TABLE IF NOT EXISTS spools (
            id INTEGER PRIMARY KEY AUTOINCREMENT,  -- the number on its label
            filament_id TEXT NOT NULL REFERENCES filaments(id),
            stock_id TEXT NOT NULL REFERENCES filament_stocks(id),
            state TEXT NOT NULL,                   -- sealed | open | empty
            net_g REAL NOT NULL,
            remaining_g REAL NOT NULL,
            tag TEXT UNIQUE,                       -- the RFID tag's spool id
            reading_g REAL,                        -- what the printer last said
            printer_id TEXT REFERENCES printers(id) ON DELETE SET NULL,
            slot INTEGER,
            tray_key TEXT NOT NULL DEFAULT '',     -- what the tray said it held
            last_printer_id TEXT,
            last_slot INTEGER,
            unloaded_at TEXT,
            place TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            opened_at TEXT,
            emptied_at TEXT
        );
        CREATE INDEX IF NOT EXISTS spools_place ON spools(printer_id, slot);
        CREATE INDEX IF NOT EXISTS spools_filament ON spools(filament_id, stock_id, state);
        CREATE TABLE IF NOT EXISTS spool_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            at TEXT NOT NULL DEFAULT (datetime('now')),
            kind TEXT NOT NULL,
            spool_id INTEGER,
            filament_id TEXT,
            stock_id TEXT,
            grams REAL NOT NULL DEFAULT 0,
            spools INTEGER NOT NULL DEFAULT 0,
            print_id TEXT,
            print_filament INTEGER,
            by TEXT,
            note TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS spool_log_spool ON spool_log(spool_id);
        CREATE INDEX IF NOT EXISTS spool_log_at ON spool_log(at);
        -- A print's filament comes off a spool once.
        CREATE UNIQUE INDEX IF NOT EXISTS spool_log_print
            ON spool_log(print_id, print_filament, COALESCE(spool_id, 0)) WHERE kind = 'print';
        CREATE TABLE IF NOT EXISTS filament_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            stock_id TEXT NOT NULL REFERENCES filament_stocks(id) ON DELETE CASCADE,
            supplier TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft',  -- draft | ordered | received | cancelled
            note TEXT NOT NULL DEFAULT '',
            created_by TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            ordered_by TEXT,
            ordered_at TEXT,
            received_at TEXT
        );
        CREATE TABLE IF NOT EXISTS filament_order_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES filament_orders(id) ON DELETE CASCADE,
            filament_id TEXT NOT NULL REFERENCES filaments(id),
            spools INTEGER NOT NULL,
            received INTEGER NOT NULL DEFAULT 0,
            price REAL                             -- per spool
        );",
    )
    .expect("failed to create inventory tables");
    // There is always a stock for what nobody claims.
    let stocks: i64 = conn.query_row("SELECT COUNT(*) FROM filament_stocks", [], |r| r.get(0)).unwrap_or(0);
    if stocks == 0 {
        conn.execute(
            "INSERT INTO filament_stocks (id, name, is_default) VALUES (?1, 'Main stock', 1)",
            params![uuid::Uuid::new_v4().to_string()],
        )
        .expect("failed to create the default stock");
    }
}

/// Something one can buy: a filament in a colour, by the spool.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Filament {
    pub id: String,
    pub brand: String,
    /// "PLA Basic"
    pub name: String,
    /// As printers name it ("PLA", "PETG-CF").
    pub material: String,
    pub color_name: String,
    /// `#RRGGBB`, "" = not known.
    pub color: String,
    /// The profiles' `filament_id` ("GFA00"), "" = none.
    pub filament_id: String,
    /// Filament on a full spool.
    pub net_g: f64,
    pub supplier: String,
    pub url: String,
    pub sku: String,
    /// Per spool.
    pub price: Option<f64>,
    /// Off: never warned about, never on a suggested order.
    pub reorder: bool,
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stock {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    /// (user id, username)
    pub managers: Vec<(String, String)>,
    /// Printers whose new spools are this stock's.
    pub printer_ids: Vec<String>,
}

/// How much of one filament one stock has, and what it should have.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Holding {
    pub stock_id: String,
    pub filament_id: String,
    /// Unopened spools that are only counted.
    pub unopened: i64,
    /// Unopened spools with a number of their own.
    pub labelled: i64,
    pub open: i64,
    /// Grams left on `open` and `labelled` spools.
    pub spool_g: f64,
    pub min_spools: Option<f64>,
    pub target_spools: Option<f64>,
    /// Spools ordered and not yet received.
    pub on_order: i64,
    /// Grams used in the last [`USAGE_DAYS`] days, and the days since the
    /// first entry for it.
    pub used_g: f64,
    pub known_days: f64,
}

/// The days [`Holding::used_g`] looks back.
pub const USAGE_DAYS: i64 = 60;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Spool {
    pub id: i64,
    pub filament_id: String,
    pub stock_id: String,
    /// sealed | open | empty
    pub state: String,
    pub net_g: f64,
    pub remaining_g: f64,
    /// Not sent anywhere: whether it has one is enough.
    #[serde(skip)]
    pub tag: Option<String>,
    #[serde(skip)]
    pub reading_g: Option<f64>,
    pub printer_id: Option<String>,
    pub slot: Option<i64>,
    #[serde(skip)]
    pub tray_key: String,
    pub place: String,
    pub note: String,
    pub created_at: String,
    pub opened_at: Option<String>,
    pub emptied_at: Option<String>,
}

/// A spool about to be recorded.
pub struct NewSpool<'a> {
    pub filament_id: &'a str,
    pub stock_id: &'a str,
    pub state: &'a str,
    pub net_g: f64,
    pub remaining_g: f64,
    pub tag: Option<&'a str>,
}

/// Who changed something, and what they said about it.
#[derive(Clone, Copy, Default)]
pub struct By<'a> {
    pub user: Option<&'a str>,
    pub note: &'a str,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogEntry {
    pub id: i64,
    pub at: String,
    pub kind: String,
    pub spool_id: Option<i64>,
    pub filament_id: Option<String>,
    pub stock_id: Option<String>,
    pub grams: f64,
    pub spools: i64,
    pub print_id: Option<String>,
    /// The print's name and printer, while the print is known.
    pub print_name: Option<String>,
    pub printer_name: Option<String>,
    /// Who sent it: decides who sees its name.
    #[serde(skip)]
    pub print_user: Option<String>,
    pub by: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OrderLine {
    pub id: i64,
    pub filament_id: String,
    pub spools: i64,
    pub received: i64,
    pub price: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Order {
    pub id: i64,
    pub stock_id: String,
    pub supplier: String,
    pub status: String,
    pub note: String,
    pub created_by: Option<String>,
    pub created_at: String,
    pub ordered_by: Option<String>,
    pub ordered_at: Option<String>,
    pub received_at: Option<String>,
    pub lines: Vec<OrderLine>,
}

const FILAMENT_SELECT: &str = "SELECT id, brand, name, material, color_name, color, filament_id, net_g, supplier, url, sku,
        price, reorder, archived FROM filaments";

fn filament_from(r: &rusqlite::Row<'_>) -> rusqlite::Result<Filament> {
    Ok(Filament {
        id: r.get(0)?,
        brand: r.get(1)?,
        name: r.get(2)?,
        material: r.get(3)?,
        color_name: r.get(4)?,
        color: r.get(5)?,
        filament_id: r.get(6)?,
        net_g: r.get(7)?,
        supplier: r.get(8)?,
        url: r.get(9)?,
        sku: r.get(10)?,
        price: r.get(11)?,
        reorder: r.get(12)?,
        archived: r.get(13)?,
    })
}

const SPOOL_SELECT: &str = "SELECT id, filament_id, stock_id, state, net_g, remaining_g, tag, reading_g, printer_id, slot,
        tray_key, place, note, created_at, opened_at, emptied_at FROM spools";

fn spool_from(r: &rusqlite::Row<'_>) -> rusqlite::Result<Spool> {
    Ok(Spool {
        id: r.get(0)?,
        filament_id: r.get(1)?,
        stock_id: r.get(2)?,
        state: r.get(3)?,
        net_g: r.get(4)?,
        remaining_g: r.get(5)?,
        tag: r.get(6)?,
        reading_g: r.get(7)?,
        printer_id: r.get(8)?,
        slot: r.get(9)?,
        tray_key: r.get(10)?,
        place: r.get(11)?,
        note: r.get(12)?,
        created_at: r.get(13)?,
        opened_at: r.get(14)?,
        emptied_at: r.get(15)?,
    })
}

fn spool_in(conn: &Connection, id: i64) -> Option<Spool> {
    conn.query_row(&format!("{SPOOL_SELECT} WHERE id = ?1"), params![id], spool_from).optional().unwrap()
}

/// A change to the ledger. `spool`: the spool it's about, if one is.
struct Change<'a> {
    kind: &'a str,
    spool: Option<i64>,
    filament: &'a str,
    stock: &'a str,
    grams: f64,
    spools: i64,
}

fn log(tx: &Transaction<'_>, c: Change<'_>, by: By<'_>) {
    tx.execute(
        "INSERT INTO spool_log (kind, spool_id, filament_id, stock_id, grams, spools, by, note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![c.kind, c.spool, c.filament, c.stock, c.grams, c.spools, by.user, by.note],
    )
    .unwrap();
}

fn add_unopened(tx: &Transaction<'_>, stock: &str, filament: &str, n: i64) {
    tx.execute(
        "INSERT INTO stock_levels (stock_id, filament_id, unopened) VALUES (?1, ?2, MAX(0, ?3))
         ON CONFLICT (stock_id, filament_id) DO UPDATE SET unopened = MAX(0, unopened + ?3)",
        params![stock, filament, n],
    )
    .unwrap();
}

fn unopened_in(conn: &Connection, stock: &str, filament: &str) -> i64 {
    conn.query_row(
        "SELECT unopened FROM stock_levels WHERE stock_id = ?1 AND filament_id = ?2",
        params![stock, filament],
        |r| r.get(0),
    )
    .optional()
    .unwrap()
    .unwrap_or(0)
}

fn insert_spool(tx: &Transaction<'_>, s: &NewSpool<'_>) -> i64 {
    tx.execute(
        "INSERT INTO spools (filament_id, stock_id, state, net_g, remaining_g, tag, reading_g, opened_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?6 IS NULL THEN NULL ELSE ?5 END,
                 CASE WHEN ?3 = 'open' THEN datetime('now') END)",
        params![s.filament_id, s.stock_id, s.state, s.net_g, s.remaining_g, s.tag],
    )
    .unwrap();
    tx.last_insert_rowid()
}

fn net_of(conn: &Connection, filament: &str) -> f64 {
    conn.query_row("SELECT net_g FROM filaments WHERE id = ?1", params![filament], |r| r.get(0)).unwrap_or(1000.0)
}

impl Db {
    #[cfg(test)]
    pub fn insert_test_printer(&self, id: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT INTO printers (id, name, machine_profile, nozzle_diameter) VALUES (?1, ?1, '', '')", params![id]).unwrap();
    }

    // -- Filaments ------------------------------------------------------------

    pub fn list_filaments(&self) -> Vec<Filament> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!("{FILAMENT_SELECT} ORDER BY material, name, brand, color_name, color")).unwrap();
        stmt.query_map([], filament_from).unwrap().filter_map(|r| r.ok()).collect()
    }

    pub fn get_filament(&self, id: &str) -> Option<Filament> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(&format!("{FILAMENT_SELECT} WHERE id = ?1"), params![id], filament_from).optional().unwrap()
    }

    /// Create or replace a filament by its id.
    pub fn save_filament(&self, f: &Filament) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO filaments (id, brand, name, material, color_name, color, filament_id, net_g, supplier, url, sku,
                                    price, reorder, archived)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT (id) DO UPDATE SET brand = ?2, name = ?3, material = ?4, color_name = ?5, color = ?6,
                filament_id = ?7, net_g = ?8, supplier = ?9, url = ?10, sku = ?11, price = ?12, reorder = ?13, archived = ?14",
            params![
                f.id, f.brand, f.name, f.material, f.color_name, f.color, f.filament_id, f.net_g, f.supplier, f.url, f.sku,
                f.price, f.reorder, f.archived
            ],
        )
        .unwrap();
    }

    // -- Stocks ---------------------------------------------------------------

    pub fn list_stocks(&self) -> Vec<Stock> {
        let conn = self.conn.lock().unwrap();
        let mut stocks: Vec<Stock> = conn
            .prepare("SELECT id, name, is_default FROM filament_stocks ORDER BY is_default DESC, name")
            .unwrap()
            .query_map([], |r| {
                Ok(Stock { id: r.get(0)?, name: r.get(1)?, is_default: r.get(2)?, managers: vec![], printer_ids: vec![] })
            })
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        let managers: Vec<(String, String, String)> = conn
            .prepare(
                "SELECT m.stock_id, m.user_id, u.username FROM stock_managers m JOIN users u ON u.id = m.user_id
                 ORDER BY u.username",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        let printers: Vec<(String, String)> = conn
            .prepare("SELECT stock_id, printer_id FROM stock_printers ORDER BY printer_id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        for s in &mut stocks {
            s.managers = managers.iter().filter(|m| m.0 == s.id).map(|m| (m.1.clone(), m.2.clone())).collect();
            s.printer_ids = printers.iter().filter(|p| p.0 == s.id).map(|p| p.1.clone()).collect();
        }
        stocks
    }

    /// Create or replace a stock: its name, managers and home printers (a
    /// printer has one home stock, so it leaves any other). `default` makes
    /// it the default in the place of the one that was.
    pub fn save_stock(&self, id: &str, name: &str, managers: &[String], printers: &[String], default: bool) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute(
            "INSERT INTO filament_stocks (id, name) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET name = ?2",
            params![id, name],
        )
        .map_err(|_| format!("there is already a stock called {name}"))?;
        if default {
            tx.execute("UPDATE filament_stocks SET is_default = (id = ?1)", params![id]).unwrap();
        }
        tx.execute("DELETE FROM stock_managers WHERE stock_id = ?1", params![id]).unwrap();
        for u in managers {
            tx.execute("INSERT OR IGNORE INTO stock_managers (stock_id, user_id) VALUES (?1, ?2)", params![id, u])
                .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM stock_printers WHERE stock_id = ?1", params![id]).unwrap();
        for p in printers {
            tx.execute("INSERT OR REPLACE INTO stock_printers (printer_id, stock_id) VALUES (?1, ?2)", params![p, id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().unwrap();
        Ok(())
    }

    /// Delete a stock that holds nothing. Its spools that are used up go to
    /// the default stock, which keeps their history; its orders are deleted.
    pub fn delete_stock(&self, id: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let default: Option<bool> =
            tx.query_row("SELECT is_default FROM filament_stocks WHERE id = ?1", params![id], |r| r.get(0)).optional().unwrap();
        match default {
            None => return Err("no such stock".into()),
            Some(true) => return Err("this is the default stock; make another one the default first".into()),
            Some(false) => {}
        }
        let holds: i64 = tx
            .query_row(
                "SELECT (SELECT COALESCE(SUM(unopened), 0) FROM stock_levels WHERE stock_id = ?1)
                      + (SELECT COUNT(*) FROM spools WHERE stock_id = ?1 AND state != 'empty')
                      + (SELECT COUNT(*) FROM filament_orders WHERE stock_id = ?1 AND status = 'ordered')",
                params![id],
                |r| r.get(0),
            )
            .unwrap();
        if holds > 0 {
            return Err("it still has spools or an open order; move them to another stock first".into());
        }
        tx.execute(
            "UPDATE spools SET stock_id = (SELECT id FROM filament_stocks WHERE is_default) WHERE stock_id = ?1",
            params![id],
        )
        .unwrap();
        tx.execute("DELETE FROM filament_stocks WHERE id = ?1", params![id]).unwrap();
        tx.commit().unwrap();
        Ok(())
    }

    // -- Levels ---------------------------------------------------------------

    /// Every stock's filaments: what's there, on order, and used lately.
    /// Only pairs with something to say.
    pub fn list_holdings(&self) -> Vec<Holding> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "WITH pairs AS (
                    SELECT stock_id, filament_id FROM stock_levels
                    UNION SELECT stock_id, filament_id FROM spools
                    UNION SELECT o.stock_id, l.filament_id FROM filament_order_lines l
                          JOIN filament_orders o ON o.id = l.order_id WHERE o.status = 'ordered'
                 ),
                 own AS (
                    SELECT stock_id, filament_id, SUM(state = 'sealed') AS labelled, SUM(state = 'open') AS open,
                           SUM(CASE WHEN state != 'empty' THEN remaining_g ELSE 0 END) AS grams
                    FROM spools GROUP BY stock_id, filament_id
                 ),
                 coming AS (
                    SELECT o.stock_id, l.filament_id, SUM(MAX(0, l.spools - l.received)) AS n
                    FROM filament_order_lines l JOIN filament_orders o ON o.id = l.order_id
                    WHERE o.status = 'ordered' GROUP BY o.stock_id, l.filament_id
                 ),
                 used AS (
                    SELECT stock_id, filament_id,
                           -SUM(CASE WHEN kind IN ('print', 'reading') AND at >= datetime('now', ?1) THEN grams ELSE 0 END) AS grams,
                           julianday('now') - julianday(MIN(at)) AS days
                    FROM spool_log WHERE filament_id IS NOT NULL GROUP BY stock_id, filament_id
                 )
                 SELECT p.stock_id, p.filament_id, COALESCE(l.unopened, 0), COALESCE(own.labelled, 0), COALESCE(own.open, 0),
                        COALESCE(own.grams, 0), l.min_spools, l.target_spools, COALESCE(coming.n, 0),
                        MAX(0, COALESCE(used.grams, 0)), COALESCE(used.days, 0)
                 FROM pairs p
                 LEFT JOIN stock_levels l ON l.stock_id = p.stock_id AND l.filament_id = p.filament_id
                 LEFT JOIN own ON own.stock_id = p.stock_id AND own.filament_id = p.filament_id
                 LEFT JOIN coming ON coming.stock_id = p.stock_id AND coming.filament_id = p.filament_id
                 LEFT JOIN used ON used.stock_id = p.stock_id AND used.filament_id = p.filament_id",
            )
            .unwrap();
        stmt.query_map(params![format!("-{USAGE_DAYS} days")], |r| {
            Ok(Holding {
                stock_id: r.get(0)?,
                filament_id: r.get(1)?,
                unopened: r.get(2)?,
                labelled: r.get(3)?,
                open: r.get(4)?,
                spool_g: r.get(5)?,
                min_spools: r.get(6)?,
                target_spools: r.get(7)?,
                on_order: r.get(8)?,
                used_g: r.get(9)?,
                known_days: r.get(10)?,
            })
        })
        .unwrap()
        .filter_map(|r| r.ok())
        .collect()
    }

    pub fn set_stock_level(&self, stock: &str, filament: &str, min: Option<f64>, target: Option<f64>) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO stock_levels (stock_id, filament_id, min_spools, target_spools) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (stock_id, filament_id) DO UPDATE SET min_spools = ?3, target_spools = ?4",
            params![stock, filament, min, target],
        )
        .unwrap();
    }

    pub fn unopened(&self, stock: &str, filament: &str) -> i64 {
        unopened_in(&self.conn.lock().unwrap(), stock, filament)
    }

    /// Someone counted the shelf: this many unopened spools (the ones that
    /// are only counted).
    pub fn count_unopened(&self, stock: &str, filament: &str, n: i64, by: By<'_>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let change = n - unopened_in(&tx, stock, filament);
        if change != 0 {
            let grams = change as f64 * net_of(&tx, filament);
            add_unopened(&tx, stock, filament, change);
            log(&tx, Change { kind: "count", spool: None, filament, stock, grams, spools: change }, by);
        }
        tx.commit().unwrap();
    }

    /// `n` new unopened spools: numbered ones (their ids come back), or
    /// more on the count.
    pub fn receive_spools(&self, stock: &str, filament: &str, n: i64, labelled: bool, by: By<'_>) -> Vec<i64> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let ids = receive(&tx, stock, filament, n, labelled, by);
        tx.commit().unwrap();
        ids
    }

    /// Give `n` counted spools to another stock.
    pub fn move_unopened(&self, from: &str, to: &str, filament: &str, n: i64, by: By<'_>) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let have = unopened_in(&tx, from, filament);
        if n > have {
            return Err(format!("only {have} unopened there"));
        }
        let grams = n as f64 * net_of(&tx, filament);
        for (stock, sign) in [(from, -1), (to, 1)] {
            add_unopened(&tx, stock, filament, sign * n);
            log(&tx, Change { kind: "move", spool: None, filament, stock, grams: sign as f64 * grams, spools: sign * n }, by);
        }
        tx.commit().unwrap();
        Ok(())
    }

    // -- Spools ---------------------------------------------------------------

    /// Spools newest first; `states` empty = all.
    pub fn list_spools(&self, states: &[&str]) -> Vec<Spool> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!("{SPOOL_SELECT} ORDER BY id DESC")).unwrap();
        stmt.query_map([], spool_from)
            .unwrap()
            .filter_map(|r| r.ok())
            .filter(|s| states.is_empty() || states.contains(&s.state.as_str()))
            .collect()
    }

    pub fn get_spool(&self, id: i64) -> Option<Spool> {
        spool_in(&self.conn.lock().unwrap(), id)
    }

    pub fn spool_by_tag(&self, tag: &str) -> Option<Spool> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(&format!("{SPOOL_SELECT} WHERE tag = ?1"), params![tag], spool_from).optional().unwrap()
    }

    /// The spools in a printer's trays.
    pub fn spools_in(&self, printer_id: &str) -> Vec<Spool> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare_cached(&format!("{SPOOL_SELECT} WHERE printer_id = ?1 AND slot IS NOT NULL")).unwrap();
        stmt.query_map(params![printer_id], spool_from).unwrap().filter_map(|r| r.ok()).collect()
    }

    /// The spool last taken out of a slot since `since` (SQLite time).
    pub fn spool_taken_from(&self, printer_id: &str, slot: i64, since: &str) -> Option<Spool> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            &format!(
                "{SPOOL_SELECT} WHERE last_printer_id = ?1 AND last_slot = ?2 AND unloaded_at >= ?3
                 ORDER BY unloaded_at DESC, id DESC LIMIT 1"
            ),
            params![printer_id, slot, since],
            spool_from,
        )
        .optional()
        .unwrap()
    }

    /// Record a spool. `from_unopened`: it was one of the counted ones, so
    /// that count goes down; `None` when there were none.
    pub fn add_spool(&self, s: &NewSpool<'_>, from_unopened: bool, by: By<'_>) -> Option<i64> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let (filament, stock) = (s.filament_id, s.stock_id);
        if from_unopened {
            if unopened_in(&tx, stock, filament) < 1 {
                return None;
            }
            add_unopened(&tx, stock, filament, -1);
        }
        let id = insert_spool(&tx, s);
        // Grams on hand: a counted spool was already there in full.
        let (kind, grams, spools) = match from_unopened {
            true => ("open", s.remaining_g - net_of(&tx, filament), -1),
            false => ("found", s.remaining_g, 0),
        };
        log(&tx, Change { kind, spool: Some(id), filament, stock, grams, spools }, by);
        tx.commit().unwrap();
        Some(id)
    }

    /// Put a spool in a tray (whatever was there comes out). It's open now.
    pub fn load_spool(&self, id: i64, printer_id: &str, slot: i64, tray_key: &str, tag: Option<&str>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute(
            "UPDATE spools SET last_printer_id = printer_id, last_slot = slot, unloaded_at = datetime('now'),
                printer_id = NULL, slot = NULL
             WHERE printer_id = ?1 AND slot = ?2 AND id != ?3",
            params![printer_id, slot, id],
        )
        .unwrap();
        tx.execute(
            "UPDATE spools SET printer_id = ?2, slot = ?3, tray_key = ?4, tag = COALESCE(tag, ?5), state = 'open',
                opened_at = COALESCE(opened_at, datetime('now')), emptied_at = NULL, place = ''
             WHERE id = ?1",
            params![id, printer_id, slot, tray_key, tag],
        )
        .unwrap();
        tx.commit().unwrap();
    }

    /// The tray says something else about the same spool now.
    pub fn set_tray_key(&self, id: i64, tray_key: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE spools SET tray_key = ?2 WHERE id = ?1", params![id, tray_key]).unwrap();
    }

    /// Take a spool out of its tray; one with no more than `empty_g` left is
    /// used up.
    pub fn unload_spool(&self, id: i64, empty_g: f64) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE spools SET last_printer_id = printer_id, last_slot = slot, unloaded_at = datetime('now'),
                printer_id = NULL, slot = NULL, tray_key = ''
             WHERE id = ?1 AND slot IS NOT NULL",
            params![id],
        )
        .unwrap();
        conn.execute(
            "UPDATE spools SET state = 'empty', emptied_at = datetime('now')
             WHERE id = ?1 AND state = 'open' AND remaining_g <= ?2",
            params![id, empty_g],
        )
        .unwrap();
    }

    pub fn note_reading(&self, id: i64, grams: f64) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE spools SET reading_g = ?2 WHERE id = ?1 AND (reading_g IS NULL OR reading_g != ?2)",
            params![id, grams],
        )
        .unwrap();
    }

    /// Say what's left on a spool. `kind`: `reading` (its printer says, and
    /// the difference is use) or `weigh` (somebody does, and it isn't).
    pub fn set_remaining(&self, id: i64, grams: f64, kind: &str, by: By<'_>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let Some(s) = spool_in(&tx, id) else { return };
        let change = grams - s.remaining_g;
        if change != 0.0 {
            tx.execute("UPDATE spools SET remaining_g = ?2 WHERE id = ?1", params![id, grams]).unwrap();
            let c = Change { kind, spool: Some(id), filament: &s.filament_id, stock: &s.stock_id, grams: change, spools: 0 };
            log(&tx, c, by);
        }
        tx.commit().unwrap();
    }

    /// Take a print's filament off a spool, once per print and filament.
    /// The log keeps what the print used even when the spool should have
    /// had less.
    pub fn use_spool(&self, id: i64, grams: f64, print_id: &str, print_filament: i64, empty_g: f64) -> bool {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let Some(s) = spool_in(&tx, id) else { return false };
        let added = tx
            .execute(
                "INSERT OR IGNORE INTO spool_log (kind, spool_id, filament_id, stock_id, grams, print_id, print_filament)
                 VALUES ('print', ?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, s.filament_id, s.stock_id, -grams, print_id, print_filament],
            )
            .unwrap();
        if added > 0 {
            tx.execute("UPDATE spools SET remaining_g = MAX(0, remaining_g - ?2) WHERE id = ?1", params![id, grams]).unwrap();
            // Already taken out: this was the end of it.
            tx.execute(
                "UPDATE spools SET state = 'empty', emptied_at = datetime('now')
                 WHERE id = ?1 AND slot IS NULL AND state = 'open' AND remaining_g <= ?2",
                params![id, empty_g],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        added > 0
    }

    /// A print used filament from a spool nobody has named (`note`: what
    /// the plate asked for).
    pub fn use_unknown(&self, grams: f64, print_id: &str, print_filament: i64, note: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO spool_log (kind, grams, print_id, print_filament, note) VALUES ('print', ?1, ?2, ?3, ?4)",
            params![-grams, print_id, print_filament, note],
        )
        .unwrap();
    }

    /// Give a spool to another stock, or say it's another filament. What
    /// it had is moved in the ledger, not used.
    pub fn move_spool(&self, id: i64, stock: &str, filament: &str, by: By<'_>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let Some(s) = spool_in(&tx, id) else { return };
        if s.stock_id == stock && s.filament_id == filament {
            return;
        }
        let spools = i64::from(s.state == "sealed");
        let out = Change {
            kind: "move",
            spool: Some(id),
            filament: &s.filament_id,
            stock: &s.stock_id,
            grams: -s.remaining_g,
            spools: -spools,
        };
        log(&tx, out, by);
        log(&tx, Change { kind: "move", spool: Some(id), filament, stock, grams: s.remaining_g, spools }, by);
        tx.execute("UPDATE spools SET stock_id = ?2, filament_id = ?3 WHERE id = ?1", params![id, stock, filament]).unwrap();
        tx.commit().unwrap();
    }

    pub fn describe_spool(&self, id: i64, place: &str, note: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE spools SET place = ?2, note = ?3 WHERE id = ?1", params![id, place, note]).unwrap();
    }

    /// It's gone: used up, or thrown away with what was left.
    pub fn discard_spool(&self, id: i64, by: By<'_>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let Some(s) = spool_in(&tx, id).filter(|s| s.state != "empty") else { return };
        let spools = -i64::from(s.state == "sealed");
        let c = Change {
            kind: "discard",
            spool: Some(id),
            filament: &s.filament_id,
            stock: &s.stock_id,
            grams: -s.remaining_g,
            spools,
        };
        log(&tx, c, by);
        tx.execute(
            "UPDATE spools SET state = 'empty', remaining_g = 0, emptied_at = datetime('now'), last_printer_id = printer_id,
                last_slot = slot, unloaded_at = datetime('now'), printer_id = NULL, slot = NULL, tray_key = ''
             WHERE id = ?1",
            params![id],
        )
        .unwrap();
        tx.commit().unwrap();
    }

    /// The ledger, newest first: a spool's, or the last `days` days' use.
    pub fn spool_log(&self, spool: Option<i64>, usage_days: Option<i64>, limit: i64) -> Vec<LogEntry> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT l.id, l.at, l.kind, l.spool_id, l.filament_id, l.stock_id, l.grams, l.spools, l.print_id, p.name,
                        p.printer_name, l.by, l.note, p.user_id
                 FROM spool_log l LEFT JOIN prints p ON p.id = l.print_id
                 WHERE (?1 IS NULL OR l.spool_id = ?1)
                   AND (?2 IS NULL OR (l.kind IN ('print', 'reading') AND l.at >= datetime('now', '-' || ?2 || ' days')))
                 ORDER BY l.id DESC LIMIT ?3",
            )
            .unwrap();
        stmt.query_map(params![spool, usage_days, limit], |r| {
            Ok(LogEntry {
                id: r.get(0)?,
                at: r.get(1)?,
                kind: r.get(2)?,
                spool_id: r.get(3)?,
                filament_id: r.get(4)?,
                stock_id: r.get(5)?,
                grams: r.get(6)?,
                spools: r.get(7)?,
                print_id: r.get(8)?,
                print_name: r.get(9)?,
                printer_name: r.get(10)?,
                by: r.get(11)?,
                note: r.get(12)?,
                print_user: r.get(13)?,
            })
        })
        .unwrap()
        .filter_map(|r| r.ok())
        .collect()
    }

    // -- Orders ---------------------------------------------------------------

    /// Orders newest first, with their lines.
    pub fn list_orders(&self) -> Vec<Order> {
        let conn = self.conn.lock().unwrap();
        let mut orders: Vec<Order> = conn
            .prepare(
                "SELECT id, stock_id, supplier, status, note, created_by, created_at, ordered_by, ordered_at, received_at
                 FROM filament_orders ORDER BY id DESC",
            )
            .unwrap()
            .query_map([], |r| {
                Ok(Order {
                    id: r.get(0)?,
                    stock_id: r.get(1)?,
                    supplier: r.get(2)?,
                    status: r.get(3)?,
                    note: r.get(4)?,
                    created_by: r.get(5)?,
                    created_at: r.get(6)?,
                    ordered_by: r.get(7)?,
                    ordered_at: r.get(8)?,
                    received_at: r.get(9)?,
                    lines: vec![],
                })
            })
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        let mut stmt = conn.prepare("SELECT order_id, id, filament_id, spools, received, price FROM filament_order_lines ORDER BY id").unwrap();
        let lines = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                OrderLine { id: r.get(1)?, filament_id: r.get(2)?, spools: r.get(3)?, received: r.get(4)?, price: r.get(5)? },
            ))
        });
        for (order, line) in lines.unwrap().filter_map(|r| r.ok()) {
            if let Some(o) = orders.iter_mut().find(|o| o.id == order) {
                o.lines.push(line);
            }
        }
        orders
    }

    pub fn get_order(&self, id: i64) -> Option<Order> {
        self.list_orders().into_iter().find(|o| o.id == id)
    }

    /// A new draft; `lines`: filament, spools, price per spool.
    pub fn add_order(&self, stock: &str, supplier: &str, lines: &[(String, i64, Option<f64>)], by: Option<&str>) -> i64 {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute(
            "INSERT INTO filament_orders (stock_id, supplier, created_by) VALUES (?1, ?2, ?3)",
            params![stock, supplier, by],
        )
        .unwrap();
        let id = tx.last_insert_rowid();
        set_lines(&tx, id, lines);
        tx.commit().unwrap();
        id
    }

    /// Change a draft: supplier, note, and (when given) all its lines.
    pub fn edit_order(&self, id: i64, supplier: &str, note: &str, lines: Option<&[(String, i64, Option<f64>)]>) {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute("UPDATE filament_orders SET supplier = ?2, note = ?3 WHERE id = ?1", params![id, supplier, note]).unwrap();
        if let Some(lines) = lines {
            tx.execute("DELETE FROM filament_order_lines WHERE order_id = ?1", params![id]).unwrap();
            set_lines(&tx, id, lines);
        }
        tx.commit().unwrap();
    }

    pub fn set_order_status(&self, id: i64, status: &str, by: Option<&str>) {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE filament_orders SET status = ?2,
                ordered_at = CASE ?2 WHEN 'ordered' THEN datetime('now') WHEN 'draft' THEN NULL ELSE ordered_at END,
                ordered_by = CASE ?2 WHEN 'ordered' THEN ?3 WHEN 'draft' THEN NULL ELSE ordered_by END,
                received_at = CASE ?2 WHEN 'received' THEN datetime('now') ELSE received_at END
             WHERE id = ?1",
            params![id, status, by],
        )
        .unwrap();
    }

    pub fn delete_order(&self, id: i64) {
        self.conn.lock().unwrap().execute("DELETE FROM filament_orders WHERE id = ?1", params![id]).unwrap();
    }

    /// Spools of an order arrived: into its stock, and off what's coming.
    /// `arrived`: line, spools, whether each gets a number. The numbers
    /// come back. An order with nothing left to come is received.
    pub fn receive_order(&self, order: &Order, arrived: &[(i64, i64, bool)], by: By<'_>) -> Vec<i64> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().unwrap();
        let mut ids = Vec::new();
        for (line_id, n, labelled) in arrived {
            let Some(line) = order.lines.iter().find(|l| l.id == *line_id) else { continue };
            tx.execute("UPDATE filament_order_lines SET received = received + ?2 WHERE id = ?1", params![line_id, n]).unwrap();
            ids.extend(receive(&tx, &order.stock_id, &line.filament_id, *n, *labelled, by));
        }
        tx.execute(
            "UPDATE filament_orders SET status = 'received', received_at = datetime('now')
             WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM filament_order_lines WHERE order_id = ?1 AND received < spools)",
            params![order.id],
        )
        .unwrap();
        tx.commit().unwrap();
        ids
    }
}

fn set_lines(tx: &Transaction<'_>, order: i64, lines: &[(String, i64, Option<f64>)]) {
    for (filament, spools, price) in lines {
        tx.execute(
            "INSERT INTO filament_order_lines (order_id, filament_id, spools, price) VALUES (?1, ?2, ?3, ?4)",
            params![order, filament, spools, price],
        )
        .unwrap();
    }
}

fn receive(tx: &Transaction<'_>, stock: &str, filament: &str, n: i64, labelled: bool, by: By<'_>) -> Vec<i64> {
    let net_g = net_of(tx, filament);
    if !labelled {
        if n > 0 {
            add_unopened(tx, stock, filament, n);
            log(tx, Change { kind: "receive", spool: None, filament, stock, grams: n as f64 * net_g, spools: n }, by);
        }
        return vec![];
    }
    (0..n)
        .map(|_| {
            let new = NewSpool { filament_id: filament, stock_id: stock, state: "sealed", net_g, remaining_g: net_g, tag: None };
            let id = insert_spool(tx, &new);
            log(tx, Change { kind: "receive", spool: Some(id), filament, stock, grams: net_g, spools: 1 }, by);
            id
        })
        .collect()
}
