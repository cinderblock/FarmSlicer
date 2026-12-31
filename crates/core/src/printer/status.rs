//! What the UI shows for a printer, whatever its make.
//!
//! Every driver turns its printer's reports into a [`PrinterStatus`]. The
//! `state` vocabulary is shared (see [`PrinterStatus::state`]); fields a
//! protocol has no notion of stay empty (AMS trays, HMS codes and
//! `print_error` are Bambu's).

use serde::{Deserialize, Serialize};

/// The normalized printer states.
pub mod state {
    pub const IDLE: &str = "IDLE";
    /// Getting ready to print: heating, levelling, homing.
    pub const PREPARE: &str = "PREPARE";
    pub const RUNNING: &str = "RUNNING";
    pub const PAUSE: &str = "PAUSE";
    pub const FINISH: &str = "FINISH";
    pub const FAILED: &str = "FAILED";
    /// Stopped by a person.
    pub const CANCELLED: &str = "CANCELLED";
    /// Bambu printers slicing a cloud job on board.
    pub const SLICING: &str = "SLICING";

    /// The printer is working on a job (sending another would interfere).
    pub fn is_busy(state: Option<&str>) -> bool {
        matches!(state, Some(PREPARE | RUNNING | PAUSE | SLICING))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Temperature {
    pub current: f64,
    pub target: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Tray {
    /// The slot number print commands use: `unit * 4 + index` for AMS trays,
    /// 254/255 for external spools.
    pub slot: i64,
    pub unit: Option<i64>,
    pub index: i64,
    /// Material ("PLA", "PETG-CF", ...); `None` for an empty slot.
    pub material: Option<String>,
    /// `#RRGGBB`
    pub color: Option<String>,
    pub name: Option<String>,
    /// The filament's id as profiles name it (`filament_id`, Bambu's
    /// `tray_info_idx`: "GFA00" = Bambu PLA Basic), when the printer says.
    pub filament_id: Option<String>,
    /// The spool's own id, off its RFID tag (Bambu `tray_uuid`). Not sent
    /// to clients: `spool` says what they need.
    #[serde(skip)]
    pub tag: Option<String>,
    /// Filament on a full spool like this one, in grams.
    #[serde(skip)]
    pub weight_g: Option<i64>,
    /// Percent left, when the AMS knows (Bambu RFID spools).
    pub remain: Option<i64>,
    /// Grams left: `remain` of the spool's weight, when the AMS knows both.
    pub remain_g: Option<i64>,
    pub nozzle_temp_min: Option<i64>,
    pub nozzle_temp_max: Option<i64>,
    /// Which nozzle the tray feeds on dual-nozzle printers, numbered like
    /// the slicer's filament map: 1 left, 2 right (its AMS unit's; an
    /// external spool's holder). `None` on single-nozzle printers.
    pub nozzle: Option<i64>,
    /// True when this spool must be explicitly chosen and is never picked
    /// automatically (auto-detected from the filament, or marked on the slot).
    #[serde(default)]
    pub specialty: bool,
    /// How `specialty` was decided: `"auto"`, `"manual"`, `"override"`
    /// (auto-detected, overridden to ordinary), or `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specialty_source: Option<String>,
    /// Why it is specialty (the auto-detected kind like `"PLA Glow"`, or a
    /// manual note like `"Sam's spool"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specialty_reason: Option<String>,
    /// The spool in it, when the inventory knows (src/inventory.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spool: Option<SpoolRef>,
}

/// A spool in the filament inventory.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SpoolRef {
    /// The number on its label.
    pub id: i64,
    pub filament_id: String,
    pub stock_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AmsUnit {
    pub id: i64,
    pub humidity: Option<i64>,
    /// Which nozzle the unit feeds on dual-nozzle printers (H2D), numbered
    /// like the slicer's filament map: 1 left, 2 right. `None` on
    /// single-nozzle printers.
    pub nozzle: Option<i64>,
    pub trays: Vec<Tray>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HmsCode {
    pub attr: i64,
    pub code: i64,
    /// What it means, in the printer maker's words, when known.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct PrinterStatus {
    pub printer_id: String,
    pub online: bool,
    /// Why the connection is down, while it is.
    pub connection_error: Option<String>,
    /// Time of the last report, RFC 3339.
    pub updated_at: Option<String>,
    /// One of [`state`]'s values; `None` until the printer says.
    pub state: Option<String>,
    /// The state as the printer named it, when that says more than `state`
    /// (Moonraker's "standby", PrusaLink's "ATTENTION", ...).
    pub vendor_state: Option<String>,
    /// Bambu `stg_cur`: the current preparation stage.
    pub stage: Option<i64>,
    pub percent: Option<i64>,
    pub remaining_minutes: Option<i64>,
    pub layer: Option<i64>,
    pub total_layers: Option<i64>,
    /// Bytes of the job's file the printer has read (Klipper's
    /// `virtual_sdcard.file_position`, OctoPrint's `progress.filepos`),
    /// while it prints: the G-code preview's place to the move.
    pub file_position: Option<i64>,
    /// The current (or last) job, for people.
    pub job_name: Option<String>,
    /// What the printer calls the current job, as reported: matches the
    /// job name FarmSlicer sends. `None` when the printer doesn't name it.
    pub job_key: Option<String>,
    /// The file the printer is printing, as reported (Bambu: the plate
    /// extracted from the project, `/data/Metadata/plate_1.gcode`).
    pub job_file: Option<String>,
    /// The printer's own error or notice text, while there is one.
    pub message: Option<String>,
    /// Bambu `print_error`, when non-zero.
    pub print_error: Option<i64>,
    /// What `print_error` means, in the printer maker's words, when known.
    pub print_error_message: Option<String>,
    /// Bambu HMS codes.
    pub hms: Vec<HmsCode>,
    pub nozzles: Vec<Temperature>,
    pub bed: Option<Temperature>,
    pub chamber: Option<f64>,
    /// Bambu speed level: 1 silent, 2 standard, 3 sport, 4 ludicrous.
    pub speed_level: Option<i64>,
    /// Speed factor in percent, for printers that take one.
    pub speed_percent: Option<i64>,
    pub wifi_signal: Option<String>,
    /// The nozzle the printer says it has, in mm as the profiles name it
    /// ("0.4"; see [`nozzle_mm`]); `None` when it doesn't say. A reported
    /// nozzle is written to the printer's record (src/equipment.rs).
    pub nozzle_diameter: Option<String>,
    pub ams: Vec<AmsUnit>,
    pub external: Vec<Tray>,
    /// Slot feeding the nozzle now (see [`Tray::slot`]).
    pub active_slot: Option<i64>,
    /// The door (front door or top cover) is open; `None` when the printer
    /// doesn't say. A door opened and closed after a print is the sign
    /// someone cleared the bed (src/dispatch.rs).
    pub door_open: Option<bool>,
}

/// A nozzle diameter in mm as the profiles name it ("0.4", "0.25"), from
/// a printer's number; `None` for nothing sensible (0 = unknown on Bambu).
pub fn nozzle_mm(mm: f64) -> Option<String> {
    if !(0.05..=3.0).contains(&mm) {
        return None;
    }
    // Two decimals at most, trailing zeros dropped: 0.40 -> "0.4".
    let s = format!("{:.2}", (mm * 100.0).round() / 100.0);
    Some(s.trim_end_matches('0').trim_end_matches('.').to_string())
}

impl PrinterStatus {
    pub fn offline(printer_id: &str, error: Option<String>) -> Self {
        Self {
            printer_id: printer_id.to_string(),
            connection_error: error,
            ..Default::default()
        }
    }

    /// Every loaded tray: AMS units, then external spools.
    pub fn loaded_trays(&self) -> Vec<&Tray> {
        self.ams
            .iter()
            .flat_map(|u| u.trays.iter())
            .chain(self.external.iter())
            .filter(|t| t.material.is_some())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::nozzle_mm;

    #[test]
    fn nozzle_names() {
        assert_eq!(nozzle_mm(0.4).as_deref(), Some("0.4"));
        assert_eq!(nozzle_mm(0.400_000_01).as_deref(), Some("0.4"));
        assert_eq!(nozzle_mm(0.25).as_deref(), Some("0.25"));
        assert_eq!(nozzle_mm(1.0).as_deref(), Some("1"));
        assert_eq!(nozzle_mm(0.0), None);
        assert_eq!(nozzle_mm(f64::NAN), None);
    }
}
