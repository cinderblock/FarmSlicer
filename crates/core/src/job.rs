//! A slicing job: what it was made from, and the config that makes.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::nozzles;
use crate::package::Package;
use crate::placement::{JobPlates, Placement};
use crate::printer::{Printer, PrinterStatus, bambu_models};
use crate::profiles::ProfileStore;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Job {
    pub id: String,
    pub model_name: String,
    pub model_path: String,
    pub status: String,
    pub progress: i32,
    pub printer_id: Option<String>,
    pub printer_name: Option<String>,
    pub routing: String,
    pub gcode_path: Option<String>,
    pub print_time_sec: Option<f64>,
    pub filament_used_g: Option<f64>,
    pub error: Option<String>,
    pub config_json: Option<String>,
    pub overrides_json: Option<String>,
    /// Current slicing step, e.g. "Generating perimeters".
    pub progress_message: Option<String>,
    /// JSON array of non-fatal slicer messages.
    pub warnings: Option<String>,
    /// Where the slicing ran: "server" (libslic3r in this process) or
    /// "browser" (the WebAssembly engine in the user's browser, G-code
    /// uploaded afterwards).
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
    /// Who created the job (None for jobs from before accounts existed).
    pub user_id: Option<String>,
    pub username: Option<String>,
    /// The group the job is charged to and shared with (None = personal).
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    /// Bytes kept on the server for this job: model (if stored) + G-code.
    pub stored_bytes: i64,
    /// The printable package (`.gcode.3mf`) on the server, when there is one.
    #[serde(skip)]
    pub package_path: Option<String>,
    /// What the package holds (crates/core/src/package/ `Package`, JSON); its
    /// presence means the job can be sent to a printer.
    pub package_json: Option<String>,
    /// Where the model was put on the bed (crates/core/src/placement.rs, JSON); None =
    /// centred as loaded. Jobs from before `plate_json` only.
    pub placement_json: Option<String>,
    /// What the job was made from (`JobInputs`, JSON).
    pub inputs_json: Option<String>,
    /// What the Slice page proposed before the user changed anything (JSON).
    pub proposed_json: Option<String>,
    /// The parts on the plate (`placement::PlateLayout`, JSON).
    pub plate_json: Option<String>,
    /// Which nozzle each filament prints from and why, on dual-nozzle
    /// printers (`nozzles::Plan`, JSON); None = the slicer chose.
    pub nozzle_plan_json: Option<String>,
    /// How many source models the job has, and how many of them stayed in
    /// the user's browser.
    pub model_count: i64,
    pub local_models: i64,
    /// The job this one was sliced again from for another printer: the
    /// first of their family (`Db::job_family`).
    pub retargeted_from: Option<String>,
}

/// What the job's package holds, if it has one.
pub fn package_of(job: &Job) -> Option<Package> {
    serde_json::from_str(job.package_json.as_deref()?).ok()
}

/// What a job was made from: the Slice page's choices, recorded so the job
/// can be sliced again (`jobs.inputs_json`). Overrides live in
/// `overrides_json`, the parts in `plate_json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JobInputs {
    pub machine: String,
    pub process: String,
    pub filaments: Vec<String>,
    #[serde(default)]
    pub bed_type: String,
    #[serde(default)]
    pub printer_id: Option<String>,
    #[serde(default)]
    pub routing: String,
    #[serde(default)]
    pub color: String,
    /// Each filament's colour (`#RRGGBB`, "" = the profile's), in filament
    /// order: what the Slice page's filament slots say. Empty = the
    /// profiles' own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub colours: Vec<String>,
    /// Changes by height, on every plate: another filament, a pause or a
    /// spool swap from a height on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub height_changes: Vec<HeightChange>,
    #[serde(default)]
    pub group_id: Option<String>,
    /// "server" or "browser".
    #[serde(default)]
    pub source: String,
}

/// A change at a height (the desktop slicers' custom G-code per height,
/// without free-form G-code): from the first layer at or above `z` print
/// with filament `filament`, or pause there, or swap the spool there (the
/// printer profile's colour-change G-code).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HeightChange {
    pub z: f64,
    pub kind: HeightChangeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filament: Option<u32>,
    /// Only on this plate (1-based); none: on every plate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HeightChangeKind {
    Filament,
    Pause,
    Swap,
}

/// The most changes by height a job may have.
const MAX_HEIGHT_CHANGES: usize = 200;

/// Parse and check a job's changes by height for `filaments` filaments.
pub fn parse_height_changes(text: &str, filaments: usize) -> Result<Vec<HeightChange>, String> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let list: Vec<HeightChange> = serde_json::from_str(text).map_err(|e| format!("height_changes: {e}"))?;
    if list.len() > MAX_HEIGHT_CHANGES {
        return Err(format!("height_changes: at most {MAX_HEIGHT_CHANGES}"));
    }
    for c in &list {
        if !(c.z.is_finite() && c.z > 0.0 && c.z <= 10_000.0) {
            return Err("height_changes: each needs a height above the plate".into());
        }
        match (c.kind, c.filament) {
            (HeightChangeKind::Filament, Some(f)) if f >= 1 && (f as usize) <= filaments => {}
            (HeightChangeKind::Filament, _) => {
                return Err(format!("height_changes: a change at {} mm names a filament the job doesn't have", c.z));
            }
            (_, None) => {}
            (_, Some(_)) => return Err("height_changes: only filament changes name a filament".into()),
        }
        if c.plate == Some(0) {
            return Err("height_changes: plates are numbered from 1".into());
        }
    }
    Ok(list)
}

/// Changes by height for a plate the job doesn't have are refused.
pub fn check_height_change_plates(changes: &[HeightChange], plates: usize) -> Result<(), String> {
    match changes.iter().find(|c| c.plate.is_some_and(|p| p as usize > plates)) {
        Some(c) => Err(format!(
            "height_changes: the change at {} mm is for plate {}, but the job has {plates}",
            c.z,
            c.plate.unwrap_or(0)
        )),
        None => Ok(()),
    }
}

/// A job's real filament colours, in filament order, `None` where nobody
/// chose one: its package names a colour then too, but a placeholder. `None`
/// for uploads: their files' colours are their own. (The web app's twin:
/// `jobColors`, web/src/jobConfig.ts.)
pub fn known_colours(job: &Job) -> Option<Vec<Option<String>>> {
    if job.source == "upload" {
        return None;
    }
    let inputs = job_inputs(job)?;
    let list = |raw: &Option<String>, key: &str| -> Value {
        raw.as_deref()
            .and_then(|j| serde_json::from_str::<Value>(j).ok())
            .and_then(|v| v.get(key).cloned())
            .unwrap_or(Value::Null)
    };
    let override_ = list(&job.overrides_json, "filament_colour");
    let profile = list(&job.config_json, "default_filament_colour");
    let at = |v: &Value, i: usize| -> Option<String> {
        let c = match v {
            Value::Array(a) => a.get(i)?.as_str()?,
            Value::String(s) if i == 0 => s,
            _ => return None,
        };
        c.starts_with('#').then(|| c.to_string())
    };
    Some(
        (0..inputs.filaments.len())
            .map(|i| {
                let own = inputs.colours.get(i).filter(|c| !c.is_empty()).cloned();
                own.or_else(|| at(&override_, i)).or_else(|| at(&profile, i))
            })
            .collect(),
    )
}

/// What a job was made from. Jobs from before `inputs_json` name their
/// profiles in the merged config (`*_settings_id`).
pub fn job_inputs(job: &Job) -> Option<JobInputs> {
    if let Some(inputs) = job.inputs_json.as_deref().and_then(|j| serde_json::from_str(j).ok()) {
        return Some(inputs);
    }
    let config: Value = serde_json::from_str(job.config_json.as_deref()?).ok()?;
    let text = |key: &str| -> String {
        match config.get(key) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(a)) => a.first().and_then(Value::as_str).unwrap_or_default().to_string(),
            _ => String::new(),
        }
    };
    let filaments = match config.get("filament_settings_id") {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(String::from).collect(),
        Some(Value::String(s)) => s.split(';').map(String::from).collect(),
        _ => Vec::new(),
    };
    let machine = text("printer_settings_id");
    if machine.is_empty() {
        return None;
    }
    Some(JobInputs {
        machine,
        process: text("print_settings_id"),
        filaments,
        bed_type: text("curr_bed_type"),
        printer_id: job.printer_id.clone(),
        routing: job.routing.clone(),
        color: String::new(),
        colours: Vec::new(),
        height_changes: Vec::new(),
        group_id: job.group_id.clone(),
        source: job.source.clone(),
    })
}

/// A job's filament colours: one `#RRGGBB` (or `#RRGGBBAA`) per filament,
/// "" for the profile's own, or none at all.
pub fn check_colours(colours: &[String], filaments: usize) -> Result<(), String> {
    if colours.is_empty() {
        return Ok(());
    }
    if colours.len() != filaments {
        return Err(format!("colours: {} given for {filaments} filament(s)", colours.len()));
    }
    let hex = |c: &str| c.len() > 1 && c[1..].chars().all(|d| d.is_ascii_hexdigit());
    match colours.iter().find(|c| !c.is_empty() && !(c.starts_with('#') && matches!(c.len(), 7 | 9) && hex(c))) {
        Some(c) => Err(format!("colours: {c:?} isn't a #RRGGBB colour")),
        None => Ok(()),
    }
}

/// The farm's printers and what each last reported.
pub type Farm = [(Printer, Option<PrinterStatus>)];

/// The config a job slices with: its profiles resolved, the overrides on
/// top, its build plate, and on dual-nozzle printers each filament's
/// nozzle (crates/core/src/nozzles.rs; unless the overrides name a filament map).
pub fn job_config(
    store: &ProfileStore,
    farm: &Farm,
    inputs: &JobInputs,
    overrides: serde_json::Map<String, Value>,
) -> Result<(serde_json::Map<String, Value>, Option<nozzles::Plan>), String> {
    let filaments: Vec<&str> = inputs.filaments.iter().map(String::as_str).collect();
    let config_str = store
        .resolve_config(&inputs.machine, &inputs.process, &filaments)
        .map_err(|e| format!("Profile error: {e}"))?;
    let mut config: serde_json::Map<String, Value> = serde_json::from_str(&config_str).map_err(|e| e.to_string())?;
    let map_given = overrides.contains_key("filament_map") || overrides.contains_key("filament_map_mode");
    config.extend(overrides);
    if !inputs.bed_type.is_empty() {
        config.insert("curr_bed_type".into(), json!(inputs.bed_type));
    }
    // The job's own colours; "" keeps the profile's.
    if inputs.colours.iter().any(|c| !c.is_empty()) {
        let own: Vec<Value> = config.get("filament_colour").and_then(Value::as_array).cloned().unwrap_or_default();
        let colours = inputs
            .colours
            .iter()
            .enumerate()
            .map(|(i, c)| match c.as_str() {
                "" => own.get(i).cloned().unwrap_or_else(|| json!("")),
                c => json!(c),
            })
            .collect();
        config.insert("filament_colour".into(), Value::Array(colours));
    }
    let plan = if map_given { None } else { plan_nozzles(store, farm, inputs, &config) };
    if let Some(plan) = &plan {
        config.insert("filament_map_mode".into(), json!("Manual"));
        config.insert("filament_map".into(), json!(plan.map().iter().map(i64::to_string).collect::<Vec<_>>()));
    }
    Ok((config, plan))
}

/// Each filament's nozzle on a dual-nozzle printer (crates/core/src/nozzles.rs), from
/// the printers the job may go to: the one picked, else every printer
/// whose model and nozzle make the job's machine profile. Their priority
/// when they agree on one, else the default.
fn plan_nozzles(store: &ProfileStore, farm: &Farm, inputs: &JobInputs, config: &serde_json::Map<String, Value>) -> Option<nozzles::Plan> {
    if !store.maps_filaments_to_nozzles(&inputs.machine) {
        return None;
    }
    let targets: Vec<&(Printer, Option<PrinterStatus>)> = match inputs.printer_id.as_deref() {
        Some(id) => farm.iter().filter(|(p, _)| p.id == id).collect(),
        None => farm
            .iter()
            .filter(|(p, _)| {
                store.resolve_machine_variant(&p.machine_profile, &p.nozzle_diameter).as_deref()
                    == Some(inputs.machine.as_str())
            })
            .collect(),
    };
    let mut priorities = targets.iter().filter_map(|(p, _)| nozzles::Priority::parse(&p.nozzle_priority));
    let priority = match priorities.next() {
        Some(first) if priorities.all(|p| p == first) => first,
        _ => nozzles::Priority::SupportRight,
    };
    let statuses: Vec<PrinterStatus> = targets.iter().filter_map(|(_, s)| s.clone()).collect();

    // Supports: 0 = the part's filament, N = filament N (parts print with 1).
    let filament_at = |key: &str| -> i64 {
        match config.get(key) {
            Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
            Some(v) => v.as_i64().unwrap_or(0),
            None => 0,
        }
    };
    let (base, interface) = (filament_at("support_filament"), filament_at("support_interface_filament"));
    let colours = config.get("filament_colour").and_then(Value::as_array);
    let filaments: Vec<nozzles::Filament> = inputs
        .filaments
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let info = store.filament_info(name);
            let n = i as i64 + 1;
            nozzles::Filament {
                material: info.as_ref().map(|f| f.tray_material.clone()).unwrap_or_default(),
                colour: colours.and_then(|c| c.get(i)).and_then(Value::as_str).filter(|c| !c.is_empty()).map(String::from),
                support: n != 1 && (n == base || n == interface || info.as_ref().is_some_and(|f| f.support)),
                printable: info.as_ref().map_or(3, |f| f.printable),
                specialty: info.as_ref().is_some_and(|f| f.specialty),
                filament_id: info.as_ref().map(|f| f.filament_id.clone()).filter(|id| !id.is_empty()),
            }
        })
        .collect();
    nozzles::plan(&filaments, &statuses, priority)
}

/// The vendor model id for a merged config's `printer_model`.
pub fn printer_model_id(store: &ProfileStore, config_json: &str) -> Option<String> {
    let config: Value = serde_json::from_str(config_json).ok()?;
    let model = config.get("printer_model")?.as_str()?;
    store
        .machine_model(model)
        .and_then(|m| m.model_id.clone())
        .or_else(|| bambu_models::id_for(model).map(String::from))
}

/// Is the config for a Bambu Lab printer? (Sliced projects are their format.)
pub fn is_bambu_config(config_json: &str) -> bool {
    serde_json::from_str::<Value>(config_json)
        .ok()
        .and_then(|c| c.get("printer_model")?.as_str().map(|m| m.starts_with("Bambu Lab")))
        .unwrap_or(false)
}

/// The job's plates; stored plates were checked when the job was created
/// (one bare plate: jobs from before several). Jobs from before plates
/// have one model, maybe placed.
pub fn job_plates(job: &Job) -> JobPlates {
    job.plate_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_else(|| {
            JobPlates::single(job.placement_json.as_deref().and_then(|j| serde_json::from_str(j).ok()))
        })
}

/// The placement of a single-part job (engines from before plates take
/// only that).
pub fn job_placement(job: &Job) -> Option<Placement> {
    job_plates(job).lone_part().and_then(|o| o.placement.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn height_changes_on_one_plate() {
        let list = parse_height_changes(r#"[{"z":5,"kind":"pause","plate":2},{"z":8,"kind":"swap"}]"#, 1).unwrap();
        assert_eq!(list[0].plate, Some(2));
        assert_eq!(list[1].plate, None);
        assert!(check_height_change_plates(&list, 2).is_ok());
        assert!(check_height_change_plates(&list, 1).unwrap_err().contains("plate 2"));
        assert!(parse_height_changes(r#"[{"z":5,"kind":"pause","plate":0}]"#, 1).is_err());
        // Every plate: not written out, so older jobs' inputs read the same.
        assert!(!serde_json::to_string(&list[1]).unwrap().contains("plate"));
    }
}
