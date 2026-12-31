//! Does a plate suit a printer: the model and nozzle it was sliced for, the
//! filaments in the printer's trays, the build plate. And the names a print
//! goes by.

use serde::Serialize;

use crate::job::Job;
use crate::package::{FilamentUse, PackageFormat, Plate};
use crate::printer::status::{PrinterStatus, Tray};
use crate::printer::{Printer, bambu_models, protocol_of};
use crate::profiles::ProfileStore;

// -- Compatibility ---------------------------------------------------------------

/// Model ids that print each other's files: the X1 family, the P1 family.
const FAMILIES: &[&[&str]] = &[&["BL-P001", "BL-P002", "C13"], &["C11", "C12"]];

fn same_family(a: &str, b: &str) -> bool {
    a == b || FAMILIES.iter().any(|f| f.contains(&a) && f.contains(&b))
}

/// Why `plate` (of a package in `format`) can't print on `printer`, if it
/// can't.
pub fn incompatibility(store: &ProfileStore, printer: &Printer, format: PackageFormat, plate: &Plate) -> Option<String> {
    let Some(protocol) = protocol_of(printer) else {
        return Some(format!("FarmSlicer can't send prints to {} printers", printer.protocol));
    };
    // Other firmware takes plain G-code, or a project's plate sliced for it
    // (sent as its G-code).
    let takes = protocol.capabilities().package;
    let other_firmware = format == PackageFormat::Gcode || plate.for_other_firmware();
    match takes {
        PackageFormat::Bambu3mf if format == PackageFormat::Gcode => {
            return Some(format!("{} takes {}; this is {}", printer.name, takes.label(), format.label()));
        }
        PackageFormat::Bambu3mf if other_firmware => {
            let model = plate.printer_model.as_deref().unwrap_or("another make's printer");
            return Some(format!("sliced for {}; {} is a Bambu Lab printer", with_article(model), printer.name));
        }
        PackageFormat::Gcode if !other_firmware => {
            return Some(format!("{} takes {}; this is {}", printer.name, takes.label(), format.label()));
        }
        _ => {}
    }
    let model_problem =
        if other_firmware { model_problem(store, printer, plate) } else { bambu_model_problem(store, printer, plate) };
    if model_problem.is_some() {
        return model_problem;
    }
    if let Some(nozzles) = plate.nozzle_diameters.as_deref() {
        let wanted: Vec<f64> = nozzles.split([',', ';']).filter_map(|n| n.trim().parse().ok()).collect();
        if let Ok(have) = printer.nozzle_diameter.trim().parse::<f64>() {
            if !wanted.is_empty() && wanted.iter().any(|w| (w - have).abs() > 1e-6) {
                return Some(format!(
                    "sliced for a {nozzles} mm nozzle; {} has {} mm",
                    printer.name, printer.nozzle_diameter
                ));
            }
        }
    }
    None
}

/// "a Prusa MK4S", "an Elegoo Centauri Carbon".
fn with_article(model: &str) -> String {
    let vowel = model.chars().next().is_some_and(|c| "AEIOUaeiou".contains(c));
    format!("{} {model}", if vowel { "an" } else { "a" })
}

/// Plain G-code: the model it was sliced for must be the printer's, when
/// the slicer named a model OrcaSlicer's profiles know (other slicers name
/// models their own way: "MK4S" for "Prusa MK4S").
fn model_problem(store: &ProfileStore, printer: &Printer, plate: &Plate) -> Option<String> {
    let want = plate.printer_model.as_deref()?.trim();
    let have = printer.machine_profile.trim();

    // PrusaSlicer uses short names (MK4IS), while Orca uses full names.
    // Check both spellings before the generic unknown-profile fallback.
    if prusa_mk4_mismatch(want, have) {
        return Some(format!("sliced for {want}; {} is {}", printer.name, with_article(have)));
    }
    if same_prusa(want, have) {
        // A high-flow nozzle prints standard G-code; the other way round
        // underextrudes, and Orca's G-code doesn't tell the printer to check.
        return (prusa_high_flow(want).1 && !prusa_high_flow(have).1)
            .then(|| format!("sliced for a high-flow nozzle; {} is set to a standard nozzle", printer.name));
    }
    if have.is_empty() || want.eq_ignore_ascii_case(have) || store.machine_model(want).is_none() {
        return None;
    }
    Some(format!("sliced for {want}; {} is {}", printer.name, with_article(have)))
}

/// OrcaSlicer lists a Prusa with a high-flow nozzle as a model of its own
/// ("Prusa MK4S HF"): the printer's name, and whether it's that one.
fn prusa_high_flow(name: &str) -> (&str, bool) {
    let name = name.trim();
    match name.strip_suffix(" HF") {
        Some(base) if base.starts_with("Prusa ") => (base, true),
        _ => (name, false),
    }
}

/// The same Prusa printer, whichever nozzle it has.
fn same_prusa(want: &str, have: &str) -> bool {
    let ((a, a_hf), (b, b_hf)) = (prusa_high_flow(want), prusa_high_flow(have));
    let variant = prusa_mk4_variant(a);
    (variant.is_some() && variant == prusa_mk4_variant(b)) || ((a_hf || b_hf) && a.eq_ignore_ascii_case(b))
}

fn prusa_mk4_variant(name: &str) -> Option<&'static str> {
    match prusa_high_flow(name).0.to_ascii_lowercase().as_str() {
        "mk4" | "mk4is" | "prusa mk4" | "original prusa mk4" | "original prusa mk4 input shaper" => Some("MK4"),
        "mk4s" | "mk4sis" | "prusa mk4s" | "original prusa mk4s" | "original prusa mk4s input shaper" => Some("MK4S"),
        _ => None,
    }
}

fn prusa_mk4_mismatch(want: &str, have: &str) -> bool {
    matches!((prusa_mk4_variant(want), prusa_mk4_variant(have)), (Some(a), Some(b)) if a != b)
}

/// Bambu projects carry the model id (`C12`); families print each other's.
fn bambu_model_problem(store: &ProfileStore, printer: &Printer, plate: &Plate) -> Option<String> {
    let have = store
        .machine_model(&printer.machine_profile)
        .and_then(|m| m.model_id.clone())
        .or_else(|| bambu_models::id_for(&printer.machine_profile).map(String::from));
    if let (Some(want), Some(have)) = (plate.printer_model_id.as_deref(), have.as_deref()) {
        if !same_family(want, have) {
            let sliced_for = store
                .machine_model_by_id(want)
                .map(|m| m.name.clone())
                .or_else(|| bambu_models::name_for(want).map(String::from))
                .unwrap_or_else(|| format!("model {want}"));
            return Some(format!(
                "sliced for {sliced_for}; {} is {}",
                printer.name,
                with_article(&printer.machine_profile)
            ));
        }
    }
    None
}

// -- AMS mapping -----------------------------------------------------------------

fn rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let h = hex.trim_start_matches('#');
    if h.len() < 6 {
        return None;
    }
    let c = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok().map(f64::from);
    Some((c(0)?, c(2)?, c(4)?))
}

/// Perceptual-ish distance ("redmean").
pub fn color_distance(a: &str, b: &str) -> f64 {
    match (rgb(a), rgb(b)) {
        (Some((r1, g1, b1)), Some((r2, g2, b2))) => {
            let rm = (r1 + r2) / 2.0;
            let (dr, dg, db) = (r1 - r2, g1 - g2, b1 - b2);
            ((2.0 + rm / 256.0) * dr * dr + 4.0 * dg * dg + (2.0 + (255.0 - rm) / 256.0) * db * db).sqrt()
        }
        _ => f64::MAX / 2.0,
    }
}

fn loaded_trays(status: &PrinterStatus) -> Vec<&Tray> {
    status.loaded_trays()
}

/// Can `tray` feed filament `f`'s nozzle? Unknown either way counts as yes.
fn same_nozzle(f: &FilamentUse, tray: &Tray) -> bool {
    match (f.nozzle, tray.nozzle) {
        (Some(want), Some(have)) => want == have,
        _ => true,
    }
}

fn nozzle_name(n: i64) -> &'static str {
    if n == 1 { "left" } else { "right" }
}

/// Does sending to `printer` map the plate's filaments to its trays (Bambu's
/// AMS)? Elsewhere the G-code names its tools and people load the spools.
pub fn maps_filaments(printer: &Printer) -> bool {
    protocol_of(printer).is_some_and(|p| p.capabilities().filament_mapping)
}

/// The filament mapping to send with a print: the one asked for, or the
/// suggestion; none for printers that don't map filaments.
pub fn mapping_for(job: &Job, printer: &Printer, plate: &Plate, asked: Option<Vec<i64>>, status: Option<&PrinterStatus>) -> Vec<i64> {
    if !maps_filaments(printer) {
        return Vec::new();
    }
    asked.unwrap_or_else(|| suggest_mapping(&with_known_colours(plate, crate::job::known_colours(job)), status))
}

/// Everything wrong with sending `plate` to `printer` with `mapping` as
/// things stand: the build plate, and the trays (where mapped).
pub fn send_problems(plate: &Plate, printer: &Printer, mapping: &[i64], status: Option<&PrinterStatus>) -> Vec<String> {
    let mut problems: Vec<String> = plate_problem(plate, printer).into_iter().collect();
    if maps_filaments(printer) {
        problems.extend(check_mapping(plate, mapping, status));
    }
    problems
}

/// External spool holders' slots.
fn is_external(slot: i64) -> bool {
    slot == 254 || slot == 255
}

/// `plate` with "" for the colours nobody chose (its package holds
/// placeholders for them).
fn with_known_colours(plate: &Plate, known: Option<Vec<Option<String>>>) -> Plate {
    let mut plate = plate.clone();
    if let Some(known) = known {
        for f in &mut plate.filaments {
            f.color = known.get(f.id as usize - 1).cloned().flatten().unwrap_or_default();
        }
    }
    plate
}

/// Is `tray` the very filament (not just the material) `f` was sliced for?
/// `None` when either doesn't say.
fn same_filament(f: &FilamentUse, tray: &Tray) -> Option<bool> {
    let have = tray.filament_id.as_deref().filter(|id| !id.is_empty())?;
    (!f.filament_id.is_empty()).then(|| f.filament_id == have)
}

/// Is less left on `tray` than `f` needs? `None` when the AMS can't tell.
fn runs_short(f: &FilamentUse, tray: &Tray) -> Option<bool> {
    match (tray.remain_g, tray.remain) {
        (Some(left), _) => Some(f.used_g > left as f64),
        (None, Some(percent)) => Some(percent == 0),
        (None, None) => None,
    }
}

/// How well each filament's tray in `mapping` suits it, for whoever decides
/// whether to go with the suggestion. Same indices as `mapping`; `None` = no
/// tray.
pub fn explain_mapping(plate: &Plate, mapping: &[i64], status: Option<&PrinterStatus>) -> Vec<Option<String>> {
    let mut why = vec![None; mapping.len()];
    let Some(status) = status else { return why };
    let trays = loaded_trays(status);
    for f in &plate.filaments {
        let i = f.id as usize - 1;
        let Some(t) = mapping.get(i).and_then(|slot| trays.iter().find(|t| t.slot == *slot)) else { continue };
        let kind = match same_filament(f, t) {
            Some(true) => "the filament it was sliced for",
            Some(false) => "the same material, but not the filament it was sliced for",
            None => "the same material",
        };
        let left = match (t.remain_g, t.remain) {
            (Some(g), _) => format!("about {g} g left"),
            (None, Some(p)) => format!("about {p}% left"),
            (None, None) => "unknown amount left".to_string(),
        };
        let name = t.name.as_deref().or(t.material.as_deref()).unwrap_or("?");
        why[i] = Some(format!("{}: {name}, {kind}, {left}", crate::specialty::slot_label(t)));
    }
    why
}

/// A tray for each filament the plate uses: same material, nearest colour,
/// each tray used once while unused ones remain. Between trays about as near
/// (all of them, for a filament without a colour): one with enough left, then
/// the very filament it was sliced for, then one whose amount is known, then
/// tray order. Index = filament id - 1;
/// -1 = not used by this plate (or nothing suitable is loaded).
///
/// Specialty trays (`Tray::specialty`) are **never** chosen automatically:
/// using one requires explicit selection (`ams_mapping` + `allow_specialty`).
///
/// An external spool only when no unused AMS tray fits: Bambu printers keep
/// reporting the external spool's last filament type with nothing loaded,
/// and a print mapped to an empty holder stops asking for filament
/// (07FF_2000_0002_0002, "External filament is missing").
pub fn suggest_mapping(plate: &Plate, status: Option<&PrinterStatus>) -> Vec<i64> {
    let len = plate.filaments.iter().map(|f| f.id as usize).max().unwrap_or(0);
    let mut mapping = vec![-1i64; len];
    let Some(status) = status else { return mapping };
    let trays = loaded_trays(status);
    let mut used: Vec<i64> = Vec::new();
    for f in &plate.filaments {
        // Same material, non-specialty only, and on dual-nozzle printers an AMS
        // that feeds the nozzle the slicer gave the filament.
        let candidates = trays.iter().filter(|t| {
            !t.specialty
                && t.material.as_deref().is_some_and(|m| m.eq_ignore_ascii_case(&f.material))
                && same_nozzle(f, t)
        });
        let best = candidates
            .map(|t| {
                // Colour distances stay below 1e3.
                let external_penalty = if is_external(t.slot) { 1e3 } else { 0.0 };
                let reuse_penalty = if used.contains(&t.slot) { 1e6 } else { 0.0 };
                let colour = if f.color.is_empty() { 0.0 } else { color_distance(&f.color, t.color.as_deref().unwrap_or("")) };
                let short = runs_short(f, t);
                let short_penalty = if short == Some(true) { 100.0 } else { 0.0 };
                let other_penalty = if same_filament(f, t) == Some(false) { 50.0 } else { 0.0 };
                let unknown_penalty = if short.is_none() { 20.0 } else { 0.0 };
                (t.slot, colour + external_penalty + reuse_penalty + short_penalty + other_penalty + unknown_penalty)
            })
            .min_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((slot, _)) = best {
            mapping[f.id as usize - 1] = slot;
            used.push(slot);
        }
    }
    mapping
}

/// Build plates as libslic3r names them (`curr_bed_type`).
pub const BED_TYPES: &[&str] = &[
    "Textured PEI Plate",
    "Cool Plate",
    "Engineering Plate",
    "High Temp Plate",
    "Textured Cool Plate",
    "Supertack Plate",
];

/// The plate was sliced for another build plate than the printer has.
pub fn plate_problem(plate: &Plate, printer: &Printer) -> Option<String> {
    let want = plate.bed_type.as_deref()?;
    let have = printer.plate_type.trim();
    (!have.is_empty() && !want.eq_ignore_ascii_case(have))
        .then(|| format!("sliced for the {want}; {} has the {have}", printer.name))
}

/// A specialty tray referenced by an AMS mapping. Returned in 409 responses
/// when the caller did not pass `allow_specialty: true`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SpecialtySlot {
    pub filament: u32,
    pub slot: i64,
    pub label: String,
    pub material: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// Specialty trays used by `mapping` against `status`. Empty = none.
pub fn specialty_in_mapping(plate: &Plate, mapping: &[i64], status: Option<&PrinterStatus>) -> Vec<SpecialtySlot> {
    let Some(status) = status else { return Vec::new() };
    let trays = loaded_trays(status);
    let mut out = Vec::new();
    for f in &plate.filaments {
        let slot = mapping.get(f.id as usize - 1).copied().unwrap_or(-1);
        if slot < 0 {
            continue;
        }
        if let Some(t) = trays.iter().find(|t| t.slot == slot && t.specialty) {
            out.push(SpecialtySlot {
                filament: f.id,
                slot: t.slot,
                label: crate::specialty::slot_label(t),
                material: t.material.clone().unwrap_or_default(),
                name: t.name.clone(),
                reason: t.specialty_reason.clone(),
                source: t.specialty_source.clone(),
            });
        }
    }
    out
}

/// Clear, actionable 409 error text when a mapping names specialty spool(s)
/// without `allow_specialty: true`.
pub fn specialty_error_message(slots: &[SpecialtySlot]) -> String {
    let list: Vec<String> = slots
        .iter()
        .map(|s| {
            let spool = s.name.as_deref().unwrap_or(&s.material);
            let why = match s.reason.as_deref() {
                Some(r) if !r.eq_ignore_ascii_case(spool) => format!(" ({r})"),
                _ => String::new(),
            };
            format!("filament {} → slot {} ({}, {}{})", s.filament, s.slot, s.label, spool, why)
        })
        .collect();
    format!(
        "specialty spool requires explicit opt-in: {}. Choose a non-specialty tray instead, or re-send with ams_mapping naming this slot and allow_specialty: true if this print specifically needs it.",
        list.join("; ")
    )
}

/// Problems with a mapping against what's loaded. Empty = fine.
pub fn check_mapping(plate: &Plate, mapping: &[i64], status: Option<&PrinterStatus>) -> Vec<String> {
    let mut problems = Vec::new();
    let trays: Vec<&Tray> = status.map(loaded_trays).unwrap_or_default();
    for f in &plate.filaments {
        let slot = mapping.get(f.id as usize - 1).copied().unwrap_or(-1);
        if slot < 0 {
            let specialty_matches: Vec<String> = trays
                .iter()
                .filter(|t| {
                    t.specialty
                        && t.material.as_deref().is_some_and(|m| m.eq_ignore_ascii_case(&f.material))
                        && same_nozzle(f, t)
                })
                .map(|t| {
                    let what = t.specialty_reason.as_deref().or(t.name.as_deref()).unwrap_or(&f.material);
                    format!("slot {} ({}: {})", t.slot, crate::specialty::slot_label(t), what)
                })
                .collect();
            if specialty_matches.is_empty() {
                problems.push(format!("filament {} ({}) has no tray", f.id, f.material));
            } else {
                problems.push(format!(
                    "filament {} ({}) has no non-specialty tray (specialty spool loaded in {}; select explicitly with ams_mapping and allow_specialty: true)",
                    f.id,
                    f.material,
                    specialty_matches.join(", ")
                ));
            }
            continue;
        }
        match trays.iter().find(|t| t.slot == slot) {
            None => problems.push(format!("filament {} ({}): slot {slot} is empty", f.id, f.material)),
            Some(t) if !t.material.as_deref().unwrap_or("").eq_ignore_ascii_case(&f.material) => {
                problems.push(format!(
                    "filament {} is {} but slot {slot} holds {}",
                    f.id,
                    f.material,
                    t.material.as_deref().unwrap_or("?")
                ))
            }
            Some(t) if !same_nozzle(f, t) => problems.push(format!(
                "filament {} prints from the {} nozzle but slot {slot} feeds the {} one",
                f.id,
                nozzle_name(f.nozzle.unwrap_or(1)),
                nozzle_name(t.nozzle.unwrap_or(2))
            )),
            // Only where the AMS knows what's left; an estimate, so whole grams.
            Some(t) if t.remain_g.is_some_and(|left| f.used_g > left as f64) => problems.push(format!(
                "filament {} needs {:.0} g but slot {slot} has about {} g left",
                f.id,
                f.used_g.ceil(),
                t.remain_g.unwrap_or(0)
            )),
            Some(_) => {}
        }
    }
    problems
}

// -- Names -----------------------------------------------------------------------

/// What the printer shows: the model's name without extensions or odd
/// characters.
pub fn display_name(model_name: &str) -> String {
    let mut stem = model_name.rsplit(['/', '\\']).next().unwrap_or(model_name).to_string();
    for ext in [".gcode.3mf", ".3mf", ".gcode", ".stl", ".step", ".stp", ".obj", ".amf"] {
        if stem.to_ascii_lowercase().ends_with(ext) {
            stem.truncate(stem.len() - ext.len());
            break;
        }
    }
    let cleaned: String = stem
        .chars()
        .map(|c| if c.is_alphanumeric() || " _-().+".contains(c) { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim();
    let short: String = trimmed.chars().take(48).collect();
    if short.is_empty() { "print".to_string() } else { short }
}

/// The file's name on the printer: unique per print so reports can't be
/// confused with another print of the same model, and plain ASCII
/// (PrusaLink refuses anything else).
pub fn file_name(display: &str, print_id: &str, format: PackageFormat) -> String {
    let safe: String = display
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c } else { '_' })
        .collect();
    format!("{safe}-{}{}", &print_id[..8], format.extension())
}

/// The format `printer` receives a package in `format` as: other firmware
/// gets a project's plate as plain G-code.
pub fn sent_as(printer: &Printer, format: PackageFormat) -> PackageFormat {
    protocol_of(printer).map_or(format, |p| p.capabilities().package)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printer::status::AmsUnit;

    #[test]
    fn prusa_model_aliases_detect_mismatch_without_rejecting_mk4_input_shaper() {
        assert!(prusa_mk4_mismatch("Prusa MK4S", "Prusa MK4"));
        assert!(prusa_mk4_mismatch("MK4S", "Prusa MK4"));
        assert!(prusa_mk4_mismatch("MK4IS", "Prusa MK4S"));
        assert!(!prusa_mk4_mismatch("MK4IS", "Prusa MK4"));
        assert!(!prusa_mk4_mismatch("Prusa MK4", "Prusa MK4"));
        assert!(!prusa_mk4_mismatch("unknown", "Prusa MK4"));
    }

    #[test]
    fn high_flow_prusas_print_standard_gcode_but_not_the_reverse() {
        let root = std::env::temp_dir().join(format!("farmslicer-prusa-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let store = ProfileStore::load(&root);
        let problem = |want: &str, have: &str| {
            let printer = Printer { name: "Left".into(), machine_profile: have.into(), ..Default::default() };
            let plate = Plate { printer_model: Some(want.into()), ..plate(vec![]) };
            model_problem(&store, &printer, &plate)
        };
        for model in ["Prusa MK4S", "Prusa CORE One", "Prusa CORE One L"] {
            let hf = format!("{model} HF");
            assert_eq!(problem(model, &hf), None);
            assert_eq!(problem(&hf, &hf), None);
            assert_eq!(
                problem(&hf, model).as_deref(),
                Some("sliced for a high-flow nozzle; Left is set to a standard nozzle")
            );
        }
        // PrusaSlicer's names, and another model's G-code.
        assert_eq!(problem("MK4S", "Prusa MK4S HF"), None);
        assert!(problem("MK4IS", "Prusa MK4S HF").is_some());
        assert!(problem("Prusa MK4S HF", "Prusa MK4").is_some());
        assert!(!same_prusa("Prusa CORE One HF", "Prusa CORE One L"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn suggest_mapping_never_picks_specialty_spools() {
        // Exact incident: PLA Glow (exact colour match, 830 g known) vs ordinary grey PLA (unknown remain).
        let glow = Tray {
            name: Some("PLA Glow".into()),
            remain: Some(83),
            remain_g: Some(830),
            specialty: true,
            specialty_source: Some("auto".into()),
            specialty_reason: Some("PLA Glow".into()),
            ..tray(0, "PLA", "#00FF00")
        };
        let grey = tray(1, "PLA", "#808080");
        let s = status_with(vec![glow.clone(), grey]);
        let p = plate(vec![(1, "PLA", "#00FF00")]);
        // Must pick ordinary grey PLA (slot 1), never Glow (slot 0).
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![1]);
        assert!(specialty_in_mapping(&p, &[1], Some(&s)).is_empty());

        // Explicitly naming slot 0 flags it as specialty.
        let spec = specialty_in_mapping(&p, &[0], Some(&s));
        assert_eq!(spec.len(), 1);
        assert_eq!(spec[0].slot, 0);
        let msg = specialty_error_message(&spec);
        assert!(msg.contains("allow_specialty: true"), "{msg}");
        assert!(msg.contains("PLA Glow"), "{msg}");

        // If ONLY a specialty spool matches, suggest_mapping returns -1 and
        // check_mapping explains that only a specialty spool is loaded.
        let only_glow = status_with(vec![glow]);
        let m = suggest_mapping(&p, Some(&only_glow));
        assert_eq!(m, vec![-1]);
        let probs = check_mapping(&p, &m, Some(&only_glow));
        assert_eq!(probs.len(), 1);
        assert!(probs[0].contains("non-specialty") && probs[0].contains("PLA Glow") && probs[0].contains("allow_specialty: true"), "{probs:?}");
    }

    #[test]
    fn mapping_warns_when_a_spool_runs_short() {
        let low = Tray { remain: Some(5), remain_g: Some(50), ..tray(0, "PLA", "#FFFFFF") };
        let unknown = tray(1, "PLA", "#000000");
        let s = status_with(vec![low, unknown]);
        let mut p = plate(vec![(1, "PLA", "#FFFFFF"), (2, "PLA", "#000000")]);
        p.filaments[0].used_g = 49.5;
        p.filaments[1].used_g = 900.0;
        // Enough, and unknown: no problem.
        assert!(check_mapping(&p, &[0, 1], Some(&s)).is_empty());
        p.filaments[0].used_g = 120.2;
        let problems = check_mapping(&p, &[0, 1], Some(&s));
        assert_eq!(problems, vec!["filament 1 needs 121 g but slot 0 has about 50 g left"]);
    }

    #[test]
    fn a_placeholder_colour_picks_no_tray() {
        // Sliced without colours: the package says grey, nobody asked for it.
        let mut s = status_with(vec![tray(0, "PLA", "#C12E1F"), tray(1, "PLA", "#808080")]);
        s.external = vec![tray(255, "PLA", "#808080")];
        let p = plate(vec![(1, "PLA", "#808080"), (2, "PLA", "#808080")]);
        assert_eq!(suggest_mapping(&with_known_colours(&p, Some(vec![None, None])), Some(&s)), vec![0, 1]);
        // A grey somebody chose, and an upload's own, do count.
        let grey = Some(vec![Some("#808080".into()), None]);
        assert_eq!(suggest_mapping(&with_known_colours(&p, grey), Some(&s)), vec![1, 0]);
        assert_eq!(suggest_mapping(&with_known_colours(&p, None), Some(&s))[0], 1);
    }

    #[test]
    fn mapping_prefers_the_sliced_filament_with_enough_left() {
        let spool = |slot, id: &str, left: Option<i64>, colour| Tray {
            filament_id: Some(id.into()),
            remain: left.map(|g| g / 10),
            remain_g: left,
            ..tray(slot, "PLA", colour)
        };
        let mut p = plate(vec![(1, "PLA", "")]);
        p.filaments[0].filament_id = "GFA00".into();
        p.filaments[0].used_g = 30.0;
        // An unnamed PLA with an unknown amount, then the sliced filament.
        let s = status_with(vec![spool(0, "GFL05", None, "#AF7933"), spool(1, "GFA00", Some(960), "#FFFFFF")]);
        let m = suggest_mapping(&p, Some(&s));
        assert_eq!(m, vec![1]);
        let why = explain_mapping(&p, &m, Some(&s));
        assert!(why[0].as_deref().is_some_and(|w| w.ends_with("the filament it was sliced for, about 960 g left")), "{why:?}");
        assert_eq!(explain_mapping(&p, &[-1], Some(&s)), vec![None]);
        // A spool that would run out gives way to one that may not.
        let s = status_with(vec![spool(0, "GFA00", Some(5), "#FFFFFF"), spool(1, "GFL05", None, "#AF7933")]);
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![1]);
        // A colour somebody chose still decides.
        p.filaments[0].color = "#AF7933".into();
        let s = status_with(vec![spool(0, "GFA00", Some(960), "#FFFFFF"), spool(1, "GFL05", None, "#AF7933")]);
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![1]);
    }

    #[test]
    fn mapping_prefers_material_then_colour() {
        let s = status_with(vec![
            tray(0, "PLA", "#FFFFFF"),
            tray(1, "PETG", "#FF0000"),
            tray(2, "PLA", "#FF1010"),
            tray(3, "PLA", "#000000"),
        ]);
        let p = plate(vec![(1, "PLA", "#EE0000"), (3, "PLA", "#FAFAFA"), (4, "ABS", "#000000")]);
        let m = suggest_mapping(&p, Some(&s));
        assert_eq!(m, vec![2, -1, 0, -1]);
        let problems = check_mapping(&p, &m, Some(&s));
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert!(problems[0].contains("ABS"));
    }

    #[test]
    fn mapping_prefers_the_ams_to_the_external_spool() {
        // An X1C that reports grey PLA on its empty external holder: green
        // PLA is nearer grey than the AMS's white, but goes to the AMS.
        let mut s = status_with(vec![
            tray(0, "PLA", "#FFFFFF"),
            tray(1, "PETG", "#000000"),
            tray(2, "PLA-S", "#FFFFFF"),
        ]);
        s.external = vec![tray(255, "PLA", "#8E9089")];
        let p = plate(vec![(1, "PLA", "#00AE42"), (2, "PLA-S", "#FFFF00")]);
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![0, 2]);
        // A second PLA: the external spool before sharing the AMS's tray.
        let p = plate(vec![(1, "PLA", "#00AE42"), (2, "PLA", "#FFFFFF")]);
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![0, 255]);
        // Nothing in the AMS: the external spool.
        let p = plate(vec![(1, "PETG", "#000000"), (2, "PLA", "#00AE42")]);
        s.ams.clear();
        assert_eq!(suggest_mapping(&p, Some(&s)), vec![-1, 255]);
    }

    #[test]
    fn dual_nozzle_mapping_keeps_each_filament_on_its_nozzle() {
        // An H2D: AMS 0 feeds the left nozzle, AMS 1 the right one.
        let on = |nozzle, t: Tray| Tray { nozzle: Some(nozzle), ..t };
        let mut s = status_with(vec![on(1, tray(0, "PLA", "#FF0000")), on(1, tray(1, "PLA-S", "#FFFFFF"))]);
        s.ams[0].nozzle = Some(1);
        s.ams.push(AmsUnit {
            id: 1,
            humidity: None,
            nozzle: Some(2),
            trays: vec![on(2, tray(4, "PLA", "#FF0000")), on(2, tray(5, "PLA-S", "#FFFFFF"))],
        });
        // The slicer put the part's PLA on the right nozzle, the support
        // interface on the left.
        let mut p = plate(vec![(1, "PLA", "#FF0000"), (2, "PLA-S", "#FFFFFF")]);
        p.filaments[0].nozzle = Some(2);
        p.filaments[1].nozzle = Some(1);
        let m = suggest_mapping(&p, Some(&s));
        assert_eq!(m, vec![4, 1]);
        assert!(check_mapping(&p, &m, Some(&s)).is_empty());
        let wrong = check_mapping(&p, &[0, 1], Some(&s));
        assert_eq!(wrong.len(), 1, "{wrong:?}");
        assert!(wrong[0].contains("right nozzle") && wrong[0].contains("left one"), "{wrong:?}");
        // Single-nozzle printers and older packages: no constraint.
        p.filaments[0].nozzle = None;
        assert!(check_mapping(&p, &[0, 1], Some(&s)).is_empty());
    }

    #[test]
    fn names_are_safe_and_unique() {
        assert_eq!(display_name("C:\\parts\\Bracket v2 (final).3mf"), "Bracket v2 (final)");
        assert_eq!(display_name("weird/na\"me.gcode.3mf"), "na_me");
        assert_eq!(file_name("Bracket v2", "1a2b3c4d-xxxx", PackageFormat::Bambu3mf), "Bracket_v2-1a2b3c4d.gcode.3mf");
        assert_eq!(file_name("Bracket v2", "1a2b3c4d-xxxx", PackageFormat::Gcode), "Bracket_v2-1a2b3c4d.gcode");
        assert_eq!(file_name("Ünïcode (v2)+", "1a2b3c4d-xxxx", PackageFormat::Gcode), "_n_code__v2__-1a2b3c4d.gcode");
    }

    #[test]
    fn families_are_interchangeable() {
        assert!(same_family("BL-P001", "C13"));
        assert!(same_family("C11", "C12"));
        assert!(!same_family("C12", "N1"));
        assert!(!same_family("O1D", "O1E"));
    }

    fn tray(slot: i64, material: &str, color: &str) -> Tray {
        Tray {
            slot,
            unit: Some(slot / 4),
            index: slot % 4,
            material: Some(material.into()),
            color: Some(color.into()),
            name: None,
            filament_id: None,
            remain: None,
            remain_g: None,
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

    fn status_with(trays: Vec<Tray>) -> PrinterStatus {
        let mut s = PrinterStatus::offline("p", None);
        s.online = true;
        s.ams = vec![AmsUnit { id: 0, humidity: None, nozzle: None, trays }];
        s
    }

    fn plate(filaments: Vec<(u32, &str, &str)>) -> Plate {
        Plate {
            index: 1,
            printer_model_id: Some("C12".into()),
            printer_model: None,
            nozzle_diameters: Some("0.4".into()),
            print_time_sec: None,
            weight_g: None,
            filaments: filaments
                .into_iter()
                .map(|(id, m, c)| FilamentUse {
                    id,
                    material: m.into(),
                    color: c.into(),
                    filament_id: String::new(),
                    used_g: 1.0,
                    used_m: 1.0,
                    nozzle: None,
                })
                .collect(),
            has_thumbnail: false,
            gcode_md5: "X".into(),
            bed_type: None,
            check: None,
            objects: Vec::new(),
        }
    }
}
