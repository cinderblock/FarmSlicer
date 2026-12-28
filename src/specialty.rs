//! Specialty spools: auto-detection from filament metadata plus per-slot
//! manual overrides (`plans/specialty-spools.md`).
//!
//! Specialty spools (glow, silk, marble, sparkle, galaxy, metal, wood,
//! translucent, aero, CF/GF-filled, or manually marked reserved/personal
//! spools) are never picked by any automatic path: tray suggestions, queue
//! auto-routing, send modes, default `ams_mapping`, or dual-nozzle side voting
//! for ordinary filaments. Using one requires explicit opt-in (`ams_mapping`
//! naming the slot plus `allow_specialty: true`).

use std::collections::HashMap;

use crate::db::{Db, TraySpecialty};
use crate::printer::status::{PrinterStatus, Tray};

/// Max characters in a tray specialty note.
pub const MAX_NOTE_CHARS: usize = 120;

/// Known Bambu `filament_id` (`tray_info_idx`) codes for specialty filaments,
/// used when a printer reports the id without a descriptive sub-brand name.
const SPECIALTY_FILAMENT_IDS: &[(&str, &str)] = &[
    ("GFA02", "PLA Metal"),
    ("GFA05", "PLA Silk"),
    ("GFA06", "PLA Silk+"),
    ("GFA07", "PLA Marble"),
    ("GFA08", "PLA Sparkle"),
    ("GFA11", "PLA Aero"),
    ("GFA12", "PLA Glow"),
    ("GFA13", "PLA Dynamic"),
    ("GFA15", "PLA Galaxy"),
    ("GFA16", "PLA Wood"),
    ("GFA17", "PLA Translucent"),
    ("GFA50", "PLA-CF"),
    ("GFB02", "ASA-Aero"),
    ("GFB50", "ABS-GF"),
    ("GFB51", "ASA-CF"),
    ("GFG01", "PETG Translucent"),
    ("GFG50", "PETG-CF"),
    ("GFG98", "PETG-CF"),
    ("GFL96", "PLA Silk"),
    ("GFL98", "PLA-CF"),
    ("GFN03", "PA-CF"),
    ("GFN04", "PAHT-CF"),
    ("GFN05", "PA6-CF"),
    ("GFN06", "PPA-CF"),
    ("GFN08", "PA6-GF"),
    ("GFN96", "PPA-GF"),
    ("GFN97", "PPA-CF"),
    ("GFN98", "PA-CF"),
    ("GFP95", "PP-GF"),
    ("GFP96", "PP-CF"),
    ("GFP98", "PE-CF"),
    ("GFT01", "PET-CF"),
    ("GFT02", "PPS-CF"),
    ("GFT98", "PPS-CF"),
];

/// Tokens in a filament or tray name that identify a specialty filament.
const NAME_KEYWORDS: &[(&str, &str)] = &[
    ("GLOW", "Glow"),
    ("LUMINOUS", "Glow"),
    ("SILK", "Silk"),
    ("MARBLE", "Marble"),
    ("SPARKLE", "Sparkle"),
    ("GALAXY", "Galaxy"),
    ("GLITTER", "Glitter"),
    ("METAL", "Metal"),
    ("METALLIC", "Metal"),
    ("WOOD", "Wood"),
    ("TRANSLUCENT", "Translucent"),
    ("TRANSPARENT", "Translucent"),
    ("RAINBOW", "Rainbow"),
    ("GRADIENT", "Gradient"),
    ("DUALCOLOR", "Multicolor"),
    ("TRICOLOR", "Multicolor"),
    ("DYNAMIC", "Dynamic"),
    ("AERO", "Aero"),
    ("CF", "CF"),
    ("GF", "GF"),
    ("CARBON", "Carbon-filled"),
    ("GLASS", "Glass-filled"),
    ("CONDUCTIVE", "Conductive"),
    ("ESD", "ESD"),
    ("MAGNETIC", "Magnetic"),
    ("CERAMIC", "Ceramic"),
    ("STONE", "Stone"),
    ("BRONZE", "Metal"),
    ("COPPER", "Metal"),
    ("BRASS", "Metal"),
    ("STEEL", "Metal"),
    ("IRON", "Metal"),
];

/// Support materials are never auto-detected as specialty: they have their own
/// tray material (`PLA-S`, `PVA`, ...) so ordinary parts never match them, and
/// support setups intentionally auto-pick them for interfaces.
fn is_support(material: Option<&str>, name: Option<&str>) -> bool {
    if let Some(m) = material.map(str::trim) {
        let up = m.to_ascii_uppercase();
        if up.ends_with("-S") || matches!(up.as_str(), "PVA" | "BVOH" | "HIPS" | "SUPPORT") {
            return true;
        }
    }
    if let Some(n) = name.map(strip_machine) {
        let lower = n.to_ascii_lowercase();
        if lower.starts_with("support") || lower.contains(" support ") {
            return true;
        }
    }
    false
}

/// Remove a profile's `@Machine ...` suffix so machine names like
/// `@BBL X1 Carbon` never trigger filament keyword checks.
fn strip_machine(name: &str) -> &str {
    name.split('@').next().unwrap_or(name).trim()
}

/// Split a string into uppercase alphanumeric tokens (`"PLA Silk+"` → `["PLA", "SILK"]`).
fn tokens(s: &str) -> impl Iterator<Item = String> + '_ {
    s.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| t.to_ascii_uppercase())
}

/// Auto-detect whether a spool or filament preset is specialty. Returns a short
/// human-readable reason (e.g. `"PLA Glow"`, `"PLA-CF"`, `"Silk"`) when detected.
pub fn detect(material: Option<&str>, name: Option<&str>, filament_id: Option<&str>) -> Option<String> {
    if is_support(material, name) {
        return None;
    }

    // 1. Material itself (e.g. "PLA-CF", "ABS-GF", "PLA-AERO").
    if let Some(mat) = material.map(str::trim).filter(|m| !m.is_empty()) {
        for tok in tokens(mat) {
            if matches!(tok.as_str(), "CF" | "GF" | "AERO") {
                return Some(mat.to_string());
            }
        }
    }

    // 2. Tray sub-brand or profile name (minus any `@Machine` suffix).
    if let Some(raw) = name.map(strip_machine).filter(|n| !n.is_empty()) {
        for tok in tokens(raw) {
            if let Some((_, label)) = NAME_KEYWORDS.iter().find(|(k, _)| *k == tok) {
                // Keep concise tray names like "PLA Glow" or "PLA Silk+" as-is;
                // use the short label for verbose vendor preset names.
                let clean = if raw.chars().count() <= 28 && !raw.contains("  ") {
                    raw.to_string()
                } else {
                    (*label).to_string()
                };
                return Some(clean);
            }
        }
    }

    // 3. Known Bambu filament id (`tray_info_idx`).
    if let Some(fid) = filament_id.map(str::trim).filter(|f| !f.is_empty()) {
        if let Some((_, label)) = SPECIALTY_FILAMENT_IDS.iter().find(|(id, _)| id.eq_ignore_ascii_case(fid)) {
            return Some((*label).to_string());
        }
    }

    None
}

/// Auto-detect specialty status for a loaded [`Tray`].
pub fn detect_tray(tray: &Tray) -> Option<String> {
    if tray.material.is_none() {
        return None;
    }
    detect(tray.material.as_deref(), tray.name.as_deref(), tray.filament_id.as_deref())
}

/// Auto-detect specialty status for a filament profile (`ProfileStore::filament_info`).
pub fn detect_preset(name: &str, material: &str, filament_id: &str, support: bool) -> bool {
    if support {
        return false;
    }
    let m = (!material.is_empty()).then_some(material);
    let fid = (!filament_id.is_empty()).then_some(filament_id);
    detect(m, Some(name), fid).is_some()
}

/// Stable fingerprint of the spool currently in `tray` (`filament_id|material|name|color`).
pub fn spool_key(tray: &Tray) -> String {
    let norm = |s: &Option<String>| s.as_deref().unwrap_or("").trim().to_ascii_uppercase();
    format!("{}|{}|{}|{}", norm(&tray.filament_id), norm(&tray.material), norm(&tray.name), norm(&tray.color))
}

/// Apply auto-detection and any manual override to one tray.
pub fn resolve_tray(tray: &mut Tray, manual: Option<&TraySpecialty>) {
    if tray.material.is_none() {
        tray.specialty = false;
        tray.specialty_source = None;
        tray.specialty_reason = None;
        return;
    }
    let auto = detect_tray(tray);
    match manual {
        Some(row) if row.specialty => {
            tray.specialty = true;
            tray.specialty_source = Some("manual".to_string());
            tray.specialty_reason = if !row.note.is_empty() {
                Some(row.note.clone())
            } else {
                auto.or_else(|| Some("Marked specialty".to_string()))
            };
        }
        Some(row) => {
            // Explicit ordinary override: only applies while the same spool is
            // still in this slot (or if saved while the slot wasn't reporting).
            let key = spool_key(tray);
            if row.spool_key.is_empty() || row.spool_key == key {
                tray.specialty = false;
                tray.specialty_source = Some("override".to_string());
                tray.specialty_reason = auto;
            } else if let Some(reason) = auto {
                tray.specialty = true;
                tray.specialty_source = Some("auto".to_string());
                tray.specialty_reason = Some(reason);
            } else {
                tray.specialty = false;
                tray.specialty_source = None;
                tray.specialty_reason = None;
            }
        }
        None => {
            if let Some(reason) = auto {
                tray.specialty = true;
                tray.specialty_source = Some("auto".to_string());
                tray.specialty_reason = Some(reason);
            } else {
                tray.specialty = false;
                tray.specialty_source = None;
                tray.specialty_reason = None;
            }
        }
    }
}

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

/// Human-readable holder + slot label matching the web UI (`AMS 1 · 2`, `AMS HT 1`, `External`).
pub fn slot_label(tray: &Tray) -> String {
    if tray.slot == 254 || tray.slot == 255 {
        return "External".to_string();
    }
    if let Some(u) = tray.unit {
        if u >= 128 {
            return format!("AMS HT {}", u - 127);
        }
        return format!("AMS {} · {}", u + 1, tray.index + 1);
    }
    format!("slot {}", tray.slot)
}

/// Sanitize a user-entered specialty note.
pub fn clean_note(note: Option<&str>) -> String {
    note.unwrap_or("")
        .trim()
        .chars()
        .take(MAX_NOTE_CHARS)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_tray(slot: i64, material: Option<&str>, name: Option<&str>, fid: Option<&str>) -> Tray {
        Tray {
            slot,
            unit: Some(slot / 4),
            index: slot % 4,
            material: material.map(String::from),
            color: Some("#80FF80".into()),
            name: name.map(String::from),
            filament_id: fid.map(String::from),
            remain: Some(83),
            remain_g: Some(830),
            nozzle_temp_min: None,
            nozzle_temp_max: None,
            nozzle: None,
            specialty: false,
            specialty_source: None,
            specialty_reason: None,
            tag: None,
            weight_g: None,
            spool: None,
        }
    }

    #[test]
    fn auto_detects_specialty_spools_and_skips_ordinary_ones() {
        // The exact incident: Bambu PLA Glow reports tray_type "PLA".
        assert_eq!(detect(Some("PLA"), Some("PLA Glow"), Some("GFA12")).as_deref(), Some("PLA Glow"));
        assert_eq!(detect(Some("PLA"), Some("PLA Silk+"), Some("GFA06")).as_deref(), Some("PLA Silk+"));
        assert_eq!(detect(Some("PLA"), Some("PLA Marble"), Some("GFA07")).as_deref(), Some("PLA Marble"));
        assert_eq!(detect(Some("PLA"), Some("PLA Sparkle"), Some("GFA08")).as_deref(), Some("PLA Sparkle"));
        assert_eq!(detect(Some("PLA"), Some("PLA Galaxy"), Some("GFA15")).as_deref(), Some("PLA Galaxy"));
        assert_eq!(detect(Some("PLA"), Some("PLA Wood"), Some("GFA16")).as_deref(), Some("PLA Wood"));
        assert_eq!(detect(Some("PETG"), Some("PETG Translucent"), Some("GFG01")).as_deref(), Some("PETG Translucent"));
        assert_eq!(detect(Some("PLA-CF"), Some("PLA-CF"), Some("GFA50")).as_deref(), Some("PLA-CF"));
        assert_eq!(detect(Some("ABS-GF"), None, None).as_deref(), Some("ABS-GF"));
        assert_eq!(detect(Some("PLA-AERO"), None, None).as_deref(), Some("PLA-AERO"));
        // Filament id alone is enough even without a sub-brand name.
        assert_eq!(detect(Some("PLA"), None, Some("GFA12")).as_deref(), Some("PLA Glow"));

        // Ordinary filaments must NOT be flagged.
        assert_eq!(detect(Some("PLA"), Some("PLA Basic"), Some("GFA00")), None);
        assert_eq!(detect(Some("PLA"), Some("PLA Matte"), Some("GFA01")), None);
        assert_eq!(detect(Some("PLA"), Some("PLA Tough+"), Some("GFA10")), None);
        assert_eq!(detect(Some("PLA"), Some("Generic PLA"), Some("GFL99")), None);
        assert_eq!(detect(Some("PETG"), Some("PETG HF"), Some("GFG02")), None);
        assert_eq!(detect(Some("ABS"), Some("Bambu ABS"), Some("GFB00")), None);
        assert_eq!(detect(Some("ASA"), Some("Bambu ASA"), Some("GFB01")), None);
        assert_eq!(detect(Some("TPU"), Some("TPU 95A"), Some("GFU01")), None);
        // Machine suffix "@BBL X1 Carbon" must NEVER trigger the "carbon" keyword.
        assert_eq!(detect(Some("PLA"), Some("Bambu PLA Basic @BBL X1 Carbon"), Some("GFA00")), None);
        // Support materials are never auto-detected as specialty.
        assert_eq!(detect(Some("PLA-S"), Some("Support For PLA"), Some("GFS02")), None);
        assert_eq!(detect(Some("PVA"), Some("Bambu PVA"), Some("GFS04")), None);
    }

    #[test]
    fn manual_override_marks_ordinary_and_unmarks_same_spool_only() {
        let mut plain = mk_tray(0, Some("PLA"), Some("PLA Basic"), Some("GFA00"));
        resolve_tray(&mut plain, None);
        assert!(!plain.specialty);

        let mark = TraySpecialty {
            printer_id: "p".into(),
            slot: 0,
            specialty: true,
            note: "Sam's spool".into(),
            spool_key: spool_key(&plain),
            updated_by: Some("sam".into()),
            updated_at: String::new(),
        };
        resolve_tray(&mut plain, Some(&mark));
        assert!(plain.specialty);
        assert_eq!(plain.specialty_source.as_deref(), Some("manual"));
        assert_eq!(plain.specialty_reason.as_deref(), Some("Sam's spool"));

        // Auto-detected Glow spool, overridden to ordinary.
        let mut glow = mk_tray(1, Some("PLA"), Some("PLA Glow"), Some("GFA12"));
        let allow_glow = TraySpecialty {
            printer_id: "p".into(),
            slot: 1,
            specialty: false,
            note: String::new(),
            spool_key: spool_key(&glow),
            updated_by: Some("owner".into()),
            updated_at: String::new(),
        };
        resolve_tray(&mut glow, Some(&allow_glow));
        assert!(!glow.specialty);
        assert_eq!(glow.specialty_source.as_deref(), Some("override"));
        assert_eq!(glow.specialty_reason.as_deref(), Some("PLA Glow"));

        // If a different specialty spool (Silk) is later loaded into slot 1,
        // the ordinary override for Glow does NOT carry over.
        let mut silk = mk_tray(1, Some("PLA"), Some("PLA Silk"), Some("GFA05"));
        resolve_tray(&mut silk, Some(&allow_glow));
        assert!(silk.specialty);
        assert_eq!(silk.specialty_source.as_deref(), Some("auto"));
        assert_eq!(silk.specialty_reason.as_deref(), Some("PLA Silk"));
    }

    #[test]
    fn empty_tray_is_never_specialty() {
        let mut empty = mk_tray(0, None, None, None);
        let mark = TraySpecialty {
            printer_id: "p".into(),
            slot: 0,
            specialty: true,
            note: "Reserved".into(),
            spool_key: String::new(),
            updated_by: None,
            updated_at: String::new(),
        };
        resolve_tray(&mut empty, Some(&mark));
        assert!(!empty.specialty);
        assert_eq!(empty.specialty_source, None);
    }
}
