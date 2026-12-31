//! Specialty spools: what's detected and how overrides apply is
//! `farmslicer_core::specialty`; this reads the overrides.

use std::collections::HashMap;

use crate::db::{Db, TraySpecialty};
use crate::printer::status::PrinterStatus;

pub use farmslicer_core::specialty::*;

/// Apply auto-detection and all saved per-slot overrides for `status.printer_id`.
pub fn apply_status(db: &Db, status: &mut PrinterStatus) {
    let overrides: HashMap<i64, TraySpecialty> = db
        .list_tray_specialties(&status.printer_id)
        .into_iter()
        .map(|row| (row.slot, row))
        .collect();
    for unit in &mut status.ams {
        for tray in &mut unit.trays {
            resolve_tray(tray, overrides.get(&tray.slot));
        }
    }
    for tray in &mut status.external {
        resolve_tray(tray, overrides.get(&tray.slot));
    }
}
