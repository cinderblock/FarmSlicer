//! Filament inventory: the rules (`plans/filament-inventory.md`). Storage is
//! in src/db/inventory.rs, the API in src/inventory_api.rs.
//!
//! - Spools are followed from what printers report ([`run`]): a tray's RFID
//!   tag is the spool's identity, and its reading corrects what we think is
//!   left. Trays without a tag hold the spool somebody said is there, until
//!   the tray empties or says it holds something else.
//! - A print that ends takes its filament off the spools it printed from
//!   ([`print_ended`]).
//! - [`level`] says what's low and how much to order.
//!
//! A tray's `remain` means nothing without a tag: external spool holders
//! report 0 with a full spool on them.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::broadcast::error::RecvError;

use crate::db::{By, Db, Filament, Holding, NewSpool, PrintRecord, Spool, USAGE_DAYS, User};
use crate::permissions::Cap;
use crate::printer::status::{PrinterStatus, SpoolRef, Tray, state};
use crate::server::AppState;

/// The spool holder of a printer that doesn't report trays (and a Bambu
/// printer's external one).
pub const HOLDER: i64 = 255;

/// A spool with this share left is used up: what's left can't be printed.
const EMPTY_SHARE: f64 = 0.02;

/// A reading (whole percents) this close to what we think isn't news.
const READING_SLACK: f64 = 0.015;

/// A tagged spool seen for the first time with this percent left is new.
const NEW_PERCENT: i64 = 90;

pub fn empty_g(net_g: f64) -> f64 {
    net_g * EMPTY_SHARE
}

// -- Bambu's colour names --------------------------------------------------------

/// A filament Bambu Lab sells, as OrcaSlicer's profiles list it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CatalogEntry {
    pub brand: String,
    pub filament_id: String,
    pub name: String,
    pub material: String,
    pub color_name: String,
    pub color: String,
    /// Bambu's colour code ("10101"), printed on the box.
    pub code: String,
}

static CATALOG: OnceLock<Vec<CatalogEntry>> = OnceLock::new();

/// Read the colour list that comes with the profiles.
pub fn init(profiles_dir: &Path) {
    let path = profiles_dir.join("BBL/filament/filaments_color_codes.json");
    let entries = match std::fs::read_to_string(&path) {
        Ok(text) => parse_catalog(&text),
        Err(e) => {
            println!("Filament colours: can't read {}: {e}; new spools get no colour names", path.display());
            Vec::new()
        }
    };
    CATALOG.set(entries).ok();
}

pub fn catalog() -> &'static [CatalogEntry] {
    CATALOG.get().map(Vec::as_slice).unwrap_or_default()
}

/// The material as printers name it, from the name it's sold under.
fn material_of(name: &str) -> String {
    let n = name.trim();
    if n.to_ascii_lowercase().starts_with("support") {
        return "Support".into();
    }
    n.split(' ').next().unwrap_or(n).to_string()
}

fn parse_catalog(text: &str) -> Vec<CatalogEntry> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return Vec::new() };
    let mut out: Vec<CatalogEntry> = v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| {
            // One colour only: a tray reports a gradient's first colour,
            // which can be another filament's.
            let colors = e["fila_color"].as_array().filter(|c| c.len() == 1)?;
            let name = e["fila_type"].as_str()?;
            Some(CatalogEntry {
                brand: "Bambu Lab".into(),
                filament_id: e["fila_id"].as_str()?.into(),
                name: name.into(),
                material: material_of(name),
                color_name: e["fila_color_name"]["en"].as_str().unwrap_or_default().into(),
                color: colors[0].as_str()?.get(..7)?.to_ascii_uppercase(),
                code: e["fila_color_code"].as_str().unwrap_or_default().into(),
            })
        })
        .collect();
    out.sort_by(|a, b| (&a.name, &a.color_name).cmp(&(&b.name, &b.color_name)));
    out
}

// -- Low, and how much to order ----------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rules {
    /// Warn when stock would run out within this many days.
    pub lead_days: f64,
    /// Without a target, order this many days of use.
    pub cover_days: f64,
}

pub fn rules(db: &Db) -> Rules {
    let days = |key: &str, default: f64| {
        db.get_setting(key).and_then(|v| v.parse::<f64>().ok()).filter(|d| (1.0..=365.0).contains(d)).unwrap_or(default)
    };
    Rules { lead_days: days("stock_lead_days", 14.0), cover_days: days("stock_cover_days", 45.0) }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Level {
    /// Unopened spools, counted and labelled.
    pub sealed: i64,
    pub on_hand_g: f64,
    pub per_day_g: f64,
    /// Days until it runs out at that rate; none when it isn't used.
    pub days_left: Option<f64>,
    /// ok | low | out: by what's on hand.
    pub state: &'static str,
    /// Spools to order now, with what's coming taken into account.
    pub order_spools: i64,
}

pub fn level(h: &Holding, f: &Filament, rules: Rules) -> Level {
    let sealed = h.unopened + h.labelled;
    let on_hand_g = h.unopened as f64 * f.net_g + h.spool_g;
    // Over two weeks at least: one big print isn't a trend.
    let per_day_g = h.used_g / h.known_days.clamp(14.0, USAGE_DAYS as f64);
    let days = |g: f64| (per_day_g > 0.0).then(|| g / per_day_g);
    let low = |g: f64| h.min_spools.is_some_and(|m| g < m * f.net_g) || days(g).is_some_and(|d| d < rules.lead_days);

    let wanted = h.min_spools.is_some_and(|m| m > 0.0) || per_day_g > 0.0;
    let state = if wanted && on_hand_g < f.net_g * 0.05 {
        "out"
    } else if low(on_hand_g) {
        "low"
    } else {
        "ok"
    };

    let covered = on_hand_g + h.on_order as f64 * f.net_g;
    let order_spools = if f.reorder && !f.archived && low(covered) {
        let goal = match (h.target_spools, h.min_spools) {
            (Some(t), _) => t * f.net_g,
            (None, Some(m)) => m * f.net_g + per_day_g * rules.cover_days,
            (None, None) => per_day_g * (rules.lead_days + rules.cover_days),
        };
        (((goal - covered) / f.net_g).ceil() as i64).max(1)
    } else {
        0
    };
    Level { sealed, on_hand_g, per_day_g, days_left: days(on_hand_g), state, order_spools }
}

// -- Who may -----------------------------------------------------------------------

/// The stocks `user` runs: all with `inventory.manage`, else those they're a
/// manager of.
pub fn managed_stocks(db: &Db, user: &User) -> Vec<String> {
    let all = user.caps.has(Cap::InventoryManage);
    db.list_stocks()
        .into_iter()
        .filter(|s| all || s.managers.iter().any(|(id, _)| *id == user.id))
        .map(|s| s.id)
        .collect()
}

// -- Trays and spools --------------------------------------------------------------

/// What tells one spool in a tray from the next: its tag, else what the
/// tray says it holds. "" = nothing known.
pub fn tray_key(t: &Tray) -> String {
    match &t.tag {
        Some(tag) => format!("tag:{tag}"),
        None if t.material.is_none() => String::new(),
        None => [&t.material, &t.color, &t.filament_id].map(|v| v.as_deref().unwrap_or_default()).join("|"),
    }
}

fn external(t: &Tray) -> bool {
    t.unit.is_none()
}

/// What the tag says is left.
fn reading(t: &Tray) -> Option<f64> {
    t.tag.as_ref().and(t.remain_g).map(|g| g as f64)
}

/// The filament a tray holds, recorded now if it wasn't: by Bambu's id and
/// colour, else by name and colour.
pub fn filament_of(db: &Db, t: &Tray) -> Filament {
    let color = t.color.clone().unwrap_or_default().to_ascii_uppercase();
    let id = t.filament_id.clone().unwrap_or_default();
    let known = catalog().iter().find(|c| c.filament_id == id && c.color == color);
    let name = t
        .name
        .clone()
        .or_else(|| known.map(|c| c.name.clone()))
        .or_else(|| catalog().iter().find(|c| c.filament_id == id).map(|c| c.name.clone()))
        .or_else(|| t.material.clone())
        .unwrap_or_else(|| "Unknown".into());
    let all = db.list_filaments();
    let same_color = |f: &&Filament| f.color.eq_ignore_ascii_case(&color);
    let found = all
        .iter()
        .filter(same_color)
        .find(|f| !id.is_empty() && f.filament_id == id)
        .or_else(|| all.iter().filter(same_color).find(|f| f.filament_id.is_empty() && f.name.eq_ignore_ascii_case(&name)));
    if let Some(f) = found {
        return f.clone();
    }
    // Others of the same line say where it's bought.
    let family = all.iter().find(|f| !id.is_empty() && f.filament_id == id);
    let f = Filament {
        id: uuid::Uuid::new_v4().to_string(),
        brand: if t.tag.is_some() || known.is_some() { "Bambu Lab".into() } else { String::new() },
        material: t.material.clone().unwrap_or_else(|| material_of(&name)),
        name,
        color_name: known.map(|c| c.color_name.clone()).unwrap_or_default(),
        sku: known.map(|c| c.code.clone()).unwrap_or_default(),
        color,
        filament_id: id,
        net_g: t.weight_g.map(|g| g as f64).unwrap_or(1000.0),
        supplier: family.map(|f| f.supplier.clone()).unwrap_or_default(),
        url: String::new(),
        price: family.and_then(|f| f.price),
        reorder: true,
        archived: false,
    };
    db.save_filament(&f);
    f
}

/// The stocks a new spool on this printer could be from, likeliest first:
/// the printer's own, the default, the others.
pub fn stock_order(db: &Db, printer_id: &str) -> Vec<String> {
    let mut stocks = db.list_stocks();
    stocks.sort_by_key(|s| match s {
        s if s.printer_ids.iter().any(|p| p == printer_id) => 0,
        s if s.is_default => 1,
        _ => 2,
    });
    stocks.into_iter().map(|s| s.id).collect()
}

/// Is this tagged spool one of the numbered ones on the shelf? Then only a
/// person can say which.
fn could_be_labelled(db: &Db, filament: &str) -> bool {
    db.list_spools(&["sealed"]).iter().any(|s| s.filament_id == filament && s.tag.is_none())
}

/// Record a spool that a printer has and we've never seen. `None`: it may be
/// a numbered one.
fn meet(db: &Db, printer_id: &str, t: &Tray) -> Option<Spool> {
    let f = filament_of(db, t);
    let left = reading(t);
    let stocks = stock_order(db, printer_id);
    let new = |stock: &str, from_unopened: bool| {
        let spool = NewSpool {
            filament_id: &f.id,
            stock_id: stock,
            state: "open",
            net_g: f.net_g,
            remaining_g: left.unwrap_or(f.net_g),
            tag: t.tag.as_deref(),
        };
        db.add_spool(&spool, from_unopened, By::default()).and_then(|id| db.get_spool(id))
    };
    if t.remain.is_none_or(|r| r >= NEW_PERCENT) {
        if let Some(s) = stocks.iter().find_map(|s| new(s, true)) {
            return Some(s);
        }
        if could_be_labelled(db, &f.id) {
            return None;
        }
    }
    new(stocks.first()?, false)
}

/// Bring our records in line with one printer's trays. `printing`: a
/// FarmSlicer print is under way, whose filament comes off when it ends, so
/// readings wait. False = look again on the next report.
fn reconcile(db: &Db, status: &PrinterStatus, printing: bool) -> bool {
    let printer = status.printer_id.as_str();
    let here = db.spools_in(printer);
    let mut settled = true;
    for t in status.ams.iter().flat_map(|u| &u.trays).chain(&status.external) {
        let key = tray_key(t);
        let held = here.iter().find(|s| s.slot == Some(t.slot));
        let Some(tag) = &t.tag else {
            match held {
                // An external holder often says nothing at all; once it
                // does, that's the spool somebody already put there.
                Some(s) if s.tray_key.is_empty() && external(t) && s.tag.is_none() => {
                    if !key.is_empty() {
                        db.set_tray_key(s.id, &key);
                    }
                }
                Some(s) if s.tray_key != key => db.unload_spool(s.id, empty_g(s.net_g)),
                _ => {}
            }
            continue;
        };
        let spool = match held {
            Some(s) if s.tag.as_ref() == Some(tag) => s.clone(),
            _ => {
                if let Some(s) = held {
                    db.unload_spool(s.id, empty_g(s.net_g));
                }
                let Some(s) = db.spool_by_tag(tag).or_else(|| meet(db, printer, t)) else { continue };
                db.load_spool(s.id, printer, t.slot, &key, None);
                s
            }
        };
        let Some(g) = reading(t) else { continue };
        db.note_reading(spool.id, g);
        if (g - spool.remaining_g).abs() <= spool.net_g * READING_SLACK {
            continue;
        }
        if printing || state::is_busy(status.state.as_deref()) {
            settled = false;
        } else {
            db.set_remaining(spool.id, g, "reading", By::default());
        }
    }
    settled
}

/// What a status says about trays: nothing to do while it's the same.
fn signature(status: &PrinterStatus) -> String {
    status
        .ams
        .iter()
        .flat_map(|u| &u.trays)
        .chain(&status.external)
        .map(|t| format!("{}={}@{:?};", t.slot, tray_key(t), reading(t)))
        .collect()
}

/// Follow the spools in every printer.
pub async fn run(app: Arc<AppState>) {
    let mut events = app.printers.subscribe();
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut tick = tokio::time::interval(Duration::from_secs(30));
    loop {
        let statuses = tokio::select! {
            event = events.recv() => match event {
                Ok(status) => vec![status],
                Err(RecvError::Lagged(_)) => app.printers.statuses(),
                Err(RecvError::Closed) => return,
            },
            // All of them again: a print that just ended may have come off
            // a spool after its last reading did.
            _ = tick.tick() => {
                seen.clear();
                app.printers.statuses()
            }
        };
        for status in statuses.iter().filter(|s| s.online) {
            let now = signature(status);
            if seen.get(&status.printer_id) == Some(&now) || app.db.get_printer(&status.printer_id).is_none() {
                continue;
            }
            let printing = !app.db.list_prints(Some(&status.printer_id), true, 1).is_empty();
            if reconcile(&app.db, status, printing) {
                seen.insert(status.printer_id.clone(), now);
            }
        }
    }
}

/// Say which spool each tray holds, and what's left on the ones the printer
/// can't tell about.
pub fn apply_status(db: &Db, status: &mut PrinterStatus) {
    let spools = db.spools_in(&status.printer_id);
    if spools.is_empty() {
        return;
    }
    for t in status.ams.iter_mut().flat_map(|u| &mut u.trays).chain(&mut status.external) {
        let Some(s) = spools.iter().find(|s| s.slot == Some(t.slot)) else { continue };
        // Changed since we last looked.
        if s.tray_key != tray_key(t) && !(external(t) && s.tray_key.is_empty()) {
            continue;
        }
        t.spool = Some(SpoolRef { id: s.id, filament_id: s.filament_id.clone(), stock_id: s.stock_id.clone() });
        if reading(t).is_none() {
            t.remain_g = Some(s.remaining_g.round() as i64);
            t.remain = Some((s.remaining_g / s.net_g * 100.0).round().clamp(0.0, 100.0) as i64);
        }
    }
}

// -- Prints --------------------------------------------------------------------------

/// How much of a print's filament came off the spool that was taken out
/// while it ran, and how much off the one there now. The first runs until
/// it's empty (or as far as its last reading says).
fn split(grams: f64, taken: Option<&Spool>, now: Option<&Spool>) -> (f64, f64) {
    match (taken, now) {
        (Some(_), None) => (grams, 0.0),
        (None, _) => (0.0, grams),
        (Some(t), Some(_)) => {
            let first = (t.remaining_g - t.reading_g.unwrap_or(0.0)).clamp(0.0, grams);
            (first, grams - first)
        }
    }
}

/// A print has ended: take what it used off its spools. All of it when it
/// finished, its progress' share when it didn't, nothing if it never began.
pub fn print_ended(app: &AppState, print: &PrintRecord, status: &str) {
    if !matches!(status, "finished" | "failed" | "cancelled") {
        return;
    }
    let db = &app.db;
    let Some(p) = db.get_print(&print.id) else { return };
    let share = match (status, &p.started_at) {
        ("finished", _) => 1.0,
        (_, Some(_)) => p.progress.clamp(0, 100) as f64 / 100.0,
        (_, None) => return,
    };
    let Some(printer) = p.printer_id.as_deref() else { return };
    let Some(package) = p.job_id.as_deref().and_then(|j| db.get_job(j)).and_then(|j| crate::printing::package_of(&j)) else {
        return;
    };
    let Some(plate) = package.plates.iter().find(|x| i64::from(x.index) == p.plate) else { return };
    let mapping: Vec<i64> = p.ams_mapping.as_deref().and_then(|m| serde_json::from_str(m).ok()).unwrap_or_default();
    let began = p.started_at.as_deref().unwrap_or(&p.created_at);
    let loaded = db.spools_in(printer);
    for f in &plate.filaments {
        let grams = crate::gcode::effective_grams(plate, f.id) * share;
        if grams <= 0.0 {
            continue;
        }
        let slot = match mapping.get((f.id as usize).wrapping_sub(1)) {
            Some(s) if *s >= 0 => Some(*s),
            // No trays to map to: the printer's one spool.
            _ if mapping.is_empty() && plate.filaments.len() == 1 => Some(HOLDER),
            _ => None,
        };
        let now = slot.and_then(|s| loaded.iter().find(|x| x.slot == Some(s)));
        let taken = slot.and_then(|s| db.spool_taken_from(printer, s, began));
        let (first, rest) = split(grams, taken.as_ref(), now);
        let mut known = false;
        for (spool, g) in [(taken.as_ref(), first), (now, rest)] {
            if let Some(s) = spool.filter(|_| g > 0.0) {
                db.use_spool(s.id, g, &p.id, i64::from(f.id), empty_g(s.net_g));
                known = true;
            }
        }
        if !known {
            db.use_unknown(grams, &p.id, i64::from(f.id), &format!("{} {}", f.material, f.color));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printer::status::AmsUnit;

    fn filament() -> Filament {
        Filament {
            id: "f".into(),
            brand: "Acme".into(),
            name: "PLA".into(),
            material: "PLA".into(),
            color_name: "Red".into(),
            color: "#FF0000".into(),
            filament_id: String::new(),
            net_g: 1000.0,
            supplier: String::new(),
            url: String::new(),
            sku: String::new(),
            price: None,
            reorder: true,
            archived: false,
        }
    }

    const RULES: Rules = Rules { lead_days: 14.0, cover_days: 45.0 };

    #[test]
    fn low_by_minimum_or_by_use() {
        // Nobody asked for any, nobody uses it: fine at nothing.
        assert_eq!(level(&Holding::default(), &filament(), RULES).state, "ok");

        let h = Holding { unopened: 1, open: 1, spool_g: 500.0, min_spools: Some(2.0), ..Default::default() };
        let l = level(&h, &filament(), RULES);
        assert_eq!((l.state, l.order_spools, l.on_hand_g, l.days_left), ("low", 1, 1500.0, None));

        // A target says how far to fill up.
        let l = level(&Holding { target_spools: Some(6.0), ..h.clone() }, &filament(), RULES);
        assert_eq!(l.order_spools, 5);

        // What's coming counts for the order, not for what's on hand.
        let l = level(&Holding { on_order: 1, ..h.clone() }, &filament(), RULES);
        assert_eq!((l.state, l.order_spools), ("low", 0));

        // 6 kg in 60 days: 100 g a day.
        let used = Holding { unopened: 1, used_g: 6000.0, known_days: 300.0, ..Default::default() };
        let l = level(&used, &filament(), RULES);
        assert_eq!((l.state, l.days_left, l.order_spools), ("low", Some(10.0), 5)); // 59 days of use, less 1 kg
        assert_eq!(level(&Holding { unopened: 2, ..used.clone() }, &filament(), RULES).state, "ok");
        assert_eq!(level(&Holding { unopened: 0, spool_g: 20.0, ..used.clone() }, &filament(), RULES).state, "out");

        // One 500 g print on the first day isn't 500 g a day.
        let new = Holding { unopened: 1, used_g: 500.0, known_days: 0.5, ..Default::default() };
        assert_eq!(level(&new, &filament(), RULES).state, "ok");

        // A one-off colour is never on an order.
        let once = Filament { reorder: false, ..filament() };
        assert_eq!(level(&h, &once, RULES).order_spools, 0);
    }

    fn tray(slot: i64, tag: Option<&str>, remain: Option<i64>) -> Tray {
        Tray {
            slot,
            unit: (slot < 254).then_some(slot / 4),
            index: slot % 4,
            material: Some("PLA".into()),
            color: Some("#FF0000".into()),
            name: tag.map(|_| "PLA Basic".into()),
            filament_id: Some("GFA00".into()),
            tag: tag.map(String::from),
            weight_g: Some(1000),
            remain,
            remain_g: remain.map(|r| r * 10),
            nozzle_temp_min: None,
            nozzle_temp_max: None,
            nozzle: None,
            specialty: false,
            specialty_source: None,
            specialty_reason: None,
            spool: None,
        }
    }

    fn holding(trays: Vec<Tray>) -> PrinterStatus {
        PrinterStatus {
            printer_id: "p1".into(),
            online: true,
            state: Some("IDLE".into()),
            external: trays.iter().filter(|t| t.unit.is_none()).cloned().collect(),
            ams: vec![AmsUnit {
                id: 0,
                humidity: None,
                nozzle: None,
                trays: trays.into_iter().filter(|t| t.unit.is_some()).collect(),
            }],
            ..Default::default()
        }
    }

    /// A database with printer p1.
    struct Farm {
        db: Db,
        dir: std::path::PathBuf,
    }
    impl Farm {
        fn new() -> Farm {
            let dir = std::env::temp_dir().join(format!("farmslicer-inventory-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let db = Db::open(&dir);
            db.insert_test_printer("p1");
            Farm { db, dir }
        }
        fn main(&self) -> String {
            self.db.list_stocks()[0].id.clone()
        }
        fn at(&self, slot: i64) -> Option<Spool> {
            self.db.spools_in("p1").into_iter().find(|s| s.slot == Some(slot))
        }
    }
    impl Drop for Farm {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.dir).ok();
        }
    }

    #[test]
    fn a_new_tagged_spool_comes_off_the_shelf() {
        let farm = Farm::new();
        let (db, main) = (&farm.db, farm.main());
        // One that was already open when we first looked.
        assert!(reconcile(db, &holding(vec![tray(0, Some("A"), Some(31))]), false));
        let a = farm.at(0).unwrap();
        assert_eq!((a.remaining_g, a.state.as_str(), &a.stock_id), (310.0, "open", &main));

        db.count_unopened(&main, &a.filament_id, 2, By::default());
        reconcile(db, &holding(vec![tray(0, Some("A"), Some(31)), tray(1, Some("B"), Some(100))]), false);
        assert_eq!(db.unopened(&main, &a.filament_id), 1);
        // The same one again, in another slot: nothing new.
        reconcile(db, &holding(vec![tray(2, Some("B"), Some(100))]), false);
        assert_eq!(db.unopened(&main, &a.filament_id), 1);
        assert_eq!(farm.at(2).unwrap().tag.as_deref(), Some("B"));
        // A used one doesn't come off the shelf.
        reconcile(db, &holding(vec![tray(3, Some("C"), Some(60))]), false);
        assert_eq!(db.unopened(&main, &a.filament_id), 1);
    }

    #[test]
    fn a_new_spool_is_its_printers_stocks_if_that_has_one() {
        let farm = Farm::new();
        let (db, main) = (&farm.db, farm.main());
        db.save_stock("own", "Own", &[], &["p1".into()], false).unwrap();
        let f = filament_of(db, &tray(0, Some("A"), None));
        db.count_unopened(&main, &f.id, 2, By::default());
        // The printer's own stock has none, so it's the main one's.
        reconcile(db, &holding(vec![tray(0, Some("A"), Some(100))]), false);
        assert_eq!(farm.at(0).unwrap().stock_id, main);
        db.count_unopened("own", &f.id, 1, By::default());
        reconcile(db, &holding(vec![tray(0, Some("B"), Some(100))]), false);
        assert_eq!(farm.at(0).unwrap().stock_id, "own");
        assert_eq!((db.unopened(&main, &f.id), db.unopened("own", &f.id)), (1, 0));
    }

    #[test]
    fn a_numbered_spool_is_for_a_person_to_say() {
        let farm = Farm::new();
        let (db, main) = (&farm.db, farm.main());
        let f = filament_of(db, &tray(0, Some("A"), None));
        db.receive_spools(&main, &f.id, 2, true, By::default());
        reconcile(db, &holding(vec![tray(0, Some("A"), Some(100))]), false);
        assert!(farm.at(0).is_none());
        // A used one can't be one of them.
        reconcile(db, &holding(vec![tray(1, Some("B"), Some(40))]), false);
        assert!(farm.at(1).is_some());
    }

    #[test]
    fn readings_wait_for_the_print() {
        let farm = Farm::new();
        let db = &farm.db;
        reconcile(db, &holding(vec![tray(0, Some("A"), Some(80))]), false);
        let left = || farm.at(0).unwrap().remaining_g;
        let lower = holding(vec![tray(0, Some("A"), Some(70))]);
        assert!(!reconcile(db, &lower, true));
        assert_eq!(left(), 800.0);
        assert!(reconcile(db, &lower, false));
        assert_eq!(left(), 700.0);
        // Within a reading's precision: ours is finer.
        db.set_remaining(farm.at(0).unwrap().id, 693.0, "weigh", By::default());
        assert!(reconcile(db, &lower, false));
        assert_eq!(left(), 693.0);
    }

    #[test]
    fn untagged_spools_stay_until_the_tray_changes() {
        let farm = Farm::new();
        let (db, main) = (&farm.db, farm.main());
        let plain = tray(1, None, None);
        // Says 0% with a full spool on it, as external holders do.
        let holder = Tray { material: None, color: None, filament_id: None, ..tray(HOLDER, None, Some(0)) };
        let f = filament_of(db, &plain);
        let add = |slot: i64, key: &str| {
            let new = NewSpool { filament_id: &f.id, stock_id: &main, state: "open", net_g: 1000.0, remaining_g: 640.0, tag: None };
            let id = db.add_spool(&new, false, By::default()).unwrap();
            db.load_spool(id, "p1", slot, key, None);
            id
        };
        let a = add(1, &tray_key(&plain));
        let b = add(HOLDER, "");
        let mut status = holding(vec![plain.clone(), holder.clone()]);
        reconcile(db, &status, false);
        apply_status(db, &mut status);
        assert_eq!(status.ams[0].trays[0].remain_g, Some(640));
        assert_eq!((status.external[0].remain_g, status.external[0].remain), (Some(640), Some(64)));
        assert_eq!(status.external[0].spool.as_ref().map(|s| s.id), Some(b));

        // The holder says what it holds now: still the same spool. The
        // tray holds something green: not the same spool.
        let green = Tray { color: Some("#00FF00".into()), ..plain };
        reconcile(db, &holding(vec![green, Tray { material: Some("PLA".into()), ..holder }]), false);
        assert_eq!(farm.at(HOLDER).map(|s| s.id), Some(b));
        assert!(farm.at(1).is_none());
        assert_eq!(db.get_spool(a).unwrap().state, "open");
    }

    #[test]
    fn a_spool_that_ran_out_mid_print_is_used_first() {
        let spool = |left: f64, reading: Option<f64>| Spool {
            id: 1,
            filament_id: "f".into(),
            stock_id: "s".into(),
            state: "open".into(),
            net_g: 1000.0,
            remaining_g: left,
            tag: None,
            reading_g: reading,
            printer_id: None,
            slot: None,
            tray_key: String::new(),
            place: String::new(),
            note: String::new(),
            created_at: String::new(),
            opened_at: None,
            emptied_at: None,
        };
        let (old, new) = (spool(300.0, None), spool(1000.0, None));
        assert_eq!(split(500.0, Some(&old), Some(&new)), (300.0, 200.0));
        assert_eq!(split(100.0, Some(&old), Some(&new)), (100.0, 0.0));
        // Taken out with 200 g still on it, says its tag.
        assert_eq!(split(500.0, Some(&spool(300.0, Some(200.0))), Some(&new)), (100.0, 400.0));
        assert_eq!(split(500.0, Some(&old), None), (500.0, 0.0));
        assert_eq!(split(500.0, None, Some(&new)), (0.0, 500.0));
    }

    #[test]
    fn a_print_counts_once() {
        let farm = Farm::new();
        let db = &farm.db;
        reconcile(db, &holding(vec![tray(0, Some("A"), Some(50))]), false);
        let id = farm.at(0).unwrap().id;
        assert!(db.use_spool(id, 120.0, "print-1", 1, 20.0));
        assert!(!db.use_spool(id, 120.0, "print-1", 1, 20.0));
        assert_eq!(db.get_spool(id).unwrap().remaining_g, 380.0);
        // More than it had: the use is kept, the spool stops at nothing.
        assert!(db.use_spool(id, 400.0, "print-2", 1, 20.0));
        assert_eq!(db.get_spool(id).unwrap().remaining_g, 0.0);
        let h = db.list_holdings();
        assert_eq!((h.len(), h[0].used_g, h[0].open), (1, 520.0, 1));
        // Out of the tray, it's used up.
        reconcile(db, &holding(vec![Tray { material: None, color: None, filament_id: None, ..tray(0, None, None) }]), false);
        assert_eq!(db.get_spool(id).unwrap().state, "empty");
    }

    #[test]
    fn orders_fill_the_stock() {
        let farm = Farm::new();
        let (db, main) = (&farm.db, farm.main());
        let f = filament_of(db, &tray(0, None, None));
        let id = db.add_order(&main, "Shop", &[(f.id.clone(), 3, Some(20.0))], Some("sam"));
        let coming = || db.list_holdings().first().map(|h| (h.unopened, h.labelled, h.on_order));
        assert_eq!(coming(), None);
        db.set_order_status(id, "ordered", Some("sam"));
        assert_eq!(coming(), Some((0, 0, 3)));
        let line = db.get_order(id).unwrap().lines[0].id;
        assert!(db.receive_order(&db.get_order(id).unwrap(), &[(line, 1, false)], By::default()).is_empty());
        assert_eq!((coming(), db.get_order(id).unwrap().status.as_str()), (Some((1, 0, 2)), "ordered"));
        let numbers = db.receive_order(&db.get_order(id).unwrap(), &[(line, 2, true)], By::default());
        assert_eq!(numbers.len(), 2);
        assert_eq!((coming(), db.get_order(id).unwrap().status.as_str()), (Some((1, 2, 0)), "received"));
        assert!(db.delete_stock(&main).is_err());
    }

    #[test]
    fn bambu_colours() {
        let text = r##"{"data": [
            {"fila_color_code": "10300", "fila_id": "GFA00", "fila_type": "PLA Basic",
             "fila_color_name": {"en": "Orange", "de": "Orange"}, "fila_color": ["#FF6A13FF"]},
            {"fila_color_code": "13900", "fila_id": "GFA05", "fila_type": "PLA Silk",
             "fila_color_name": {"en": "Dawn"}, "fila_color": ["#FF6A13FF", "#000000FF"]},
            {"fila_color_code": "65102", "fila_id": "GFS02", "fila_type": "Support for PLA",
             "fila_color_name": {"en": "White"}, "fila_color": ["#ffffffff"]}
        ]}"##;
        let c = parse_catalog(text);
        assert_eq!(c.len(), 2);
        assert_eq!((c[0].color_name.as_str(), c[0].color.as_str(), c[0].material.as_str()), ("Orange", "#FF6A13", "PLA"));
        assert_eq!((c[1].material.as_str(), c[1].color.as_str()), ("Support", "#FFFFFF"));
        assert!(parse_catalog("nonsense").is_empty());
    }
}
