//! The demo's backend, the part the server does in Rust
//! (`farmslicer_core`), for the browser: compiled to WebAssembly
//! (`wasm32-wasip1`) and called by the demo's service worker
//! (web/demo/README.md). Files (profiles, G-code, sliced projects) are in
//! the in-memory file system the page gives WASI.
//!
//! One function, [`call`]: JSON in, JSON out.

mod abi;

use std::cell::OnceCell;
use std::path::Path;

use farmslicer_core::gcode::{self, Limits};
use farmslicer_core::job::{self, Job, JobInputs};
use farmslicer_core::matching;
use farmslicer_core::package::{self, Package, PackageFormat, Plate};
use farmslicer_core::placement::JobPlates;
use farmslicer_core::printer::{Printer, PrinterStatus, protocol_of};
use farmslicer_core::profiles::ProfileStore;
use farmslicer_core::specialty;
use serde::Deserialize;
use serde_json::{Map, Value, json};

thread_local! {
    static STORE: OnceCell<ProfileStore> = const { OnceCell::new() };
}

/// What the service worker asks for. Paths are in the in-memory file system.
#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
enum Ask {
    /// Read the profiles (OrcaSlicer's `resources/profiles` layout). First.
    Load { profiles: String },
    /// `GET /api/profiles/resolve`.
    Resolve { machine: String, process: String, filament: String },
    /// `GET /api/profiles/resolve-single`.
    ResolveSingle { name: String },
    /// What `POST /api/jobs` checks and works out.
    NewJob {
        inputs: JobInputs,
        #[serde(default)]
        overrides: Map<String, Value>,
        /// The `plates` (or `plate`) field; "" = one part, centred.
        #[serde(default)]
        plates: String,
        /// The `height_changes` field.
        #[serde(default)]
        height_changes: String,
        models: usize,
    },
    /// Read and check what the slicer wrote. `own`: it's the job's G-code,
    /// not a project, so where its comments are silent the slicer's numbers
    /// stand.
    Inspect {
        path: String,
        #[serde(default)]
        own: Option<Reported>,
    },
    /// A plate's picture, written to `to`; the answer is its MIME type.
    Thumbnail { path: String, format: PackageFormat, plate: u32, to: String },
    /// A plate's G-code, written to `to`.
    PlateGcode { path: String, format: PackageFormat, plate: u32, to: String },
    /// How a job's plate suits each printer (`GET /api/jobs/{id}/targets`).
    /// `mapping`: the trays asked for, else the suggestion.
    Fit {
        job: Box<Job>,
        #[serde(default)]
        plate: Option<u32>,
        printers: Vec<OnFarm>,
        #[serde(default)]
        mapping: Option<Vec<i64>>,
    },
    /// The names a print of `model` goes by.
    Names { model: String, print_id: String, printer: Box<Printer>, format: PackageFormat },
}

#[derive(Deserialize)]
struct Reported {
    print_time_sec: f64,
    filament_used_g: f64,
}

#[derive(Deserialize)]
struct OnFarm {
    printer: Printer,
    status: Option<PrinterStatus>,
}

/// Answer `{"do": ...}`: `{"ok": answer}` or `{"error": why}`.
pub fn call(ask: &[u8]) -> Vec<u8> {
    let answer = serde_json::from_slice::<Ask>(ask).map_err(|e| format!("the demo asked wrong: {e}")).and_then(answer);
    let body = match answer {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "error": e }),
    };
    serde_json::to_vec(&body).expect("JSON serializes")
}

fn answer(ask: Ask) -> Result<Value, String> {
    if let Ask::Load { profiles } = &ask {
        let store = ProfileStore::load(Path::new(profiles));
        let machines = store.instantiable_machines().len();
        return STORE.with(|s| s.set(store)).map(|()| json!(machines)).map_err(|_| "loaded already".into());
    }
    STORE.with(|s| with_store(s.get().ok_or("the profiles aren't loaded")?, ask))
}

fn parsed(config: Result<String, String>) -> Result<Value, String> {
    serde_json::from_str(&config.map_err(|e| format!("Profile error: {e}"))?).map_err(|e| e.to_string())
}

fn with_store(store: &ProfileStore, ask: Ask) -> Result<Value, String> {
    match ask {
        Ask::Load { .. } => unreachable!("answered above"),
        Ask::Resolve { machine, process, filament } => parsed(store.resolve_config(&machine, &process, &[&filament])),
        Ask::ResolveSingle { name } => parsed(store.resolve_single(&name)),
        Ask::NewJob { mut inputs, overrides, plates, height_changes, models } => {
            job::check_colours(&inputs.colours, inputs.filaments.len())?;
            inputs.height_changes = job::parse_height_changes(&height_changes, inputs.filaments.len().max(1))?;
            if !inputs.bed_type.is_empty() && !matching::BED_TYPES.contains(&inputs.bed_type.as_str()) {
                return Err(format!("unknown build plate {:?}", inputs.bed_type));
            }
            let plates = if plates.is_empty() { JobPlates::single(None) } else { JobPlates::parse(&plates, models)? };
            job::check_height_change_plates(&inputs.height_changes, plates.plates.len())?;
            // The demo's printers all have one nozzle: no farm to ask.
            let (config, _) = job::job_config(store, &[], &inputs, overrides)?;
            let config_json = Value::Object(config).to_string();
            let bambu = job::is_bambu_config(&config_json);
            Ok(json!({
                "inputs": inputs,
                "plate_json": plates.to_json(),
                "plates": plates.plates,
                "placement": plates.lone_part().and_then(|o| o.placement.clone()),
                "package": bambu || plates.several(),
                "printer_model_id": if bambu { job::printer_model_id(store, &config_json) } else { None },
                "config_json": config_json,
            }))
        }
        Ask::Inspect { path, own } => {
            let path = Path::new(&path);
            let mut pkg = package::inspect(path)?;
            if let Some(own) = own {
                pkg.fill_in(Some(own.print_time_sec), Some(own.filament_used_g));
            }
            let checks = gcode::check_package(path, &pkg, &Limits::default())?;
            for plate in &mut pkg.plates {
                plate.check = checks.get(&plate.index).cloned();
            }
            Ok(json!({
                "package_json": serde_json::to_string(&pkg).expect("packages serialize"),
                "print_time_sec": pkg.total_time_sec(),
                "filament_used_g": pkg.total_grams(),
            }))
        }
        Ask::Thumbnail { path, format, plate, to } => {
            let picture = package::thumbnail(Path::new(&path), format, plate).ok_or("no picture")?;
            std::fs::write(to, picture.bytes).map_err(|e| e.to_string())?;
            Ok(json!(picture.content_type))
        }
        Ask::PlateGcode { path, format, plate, to } => {
            std::fs::write(to, package::plate_gcode(Path::new(&path), format, plate)?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        Ask::Fit { job, plate, printers, mapping } => {
            let pkg = job::package_of(&job).ok_or("no package")?;
            let first = pkg.plates.first().ok_or("no package")?.index;
            let plate = pkg.plate(plate.unwrap_or(first)).ok_or("no such plate")?;
            let fits: Vec<Value> =
                printers.into_iter().map(|p| fit(store, &job, &pkg, plate, p, mapping.clone())).collect();
            Ok(json!({ "format": pkg.format, "plates": pkg.plates, "plate": plate, "fits": fits }))
        }
        Ask::Names { model, print_id, printer, format } => {
            let name = matching::display_name(&model);
            let file = matching::file_name(&name, &print_id, matching::sent_as(&printer, format));
            Ok(json!({ "name": name, "file_name": file }))
        }
    }
}

fn fit(store: &ProfileStore, job: &Job, pkg: &Package, plate: &Plate, on: OnFarm, asked: Option<Vec<i64>>) -> Value {
    let OnFarm { printer, mut status } = on;
    for tray in status.iter_mut().flat_map(|s| s.ams.iter_mut().flat_map(|u| &mut u.trays).chain(&mut s.external)) {
        specialty::resolve_tray(tray, None);
    }
    let status = status.as_ref();
    let mapping = matching::mapping_for(job, &printer, plate, asked, status);
    let special = matching::specialty_in_mapping(plate, &mapping, status);
    json!({
        "printer_id": printer.id,
        "capabilities": protocol_of(&printer).map(|p| p.capabilities()),
        "incompatible": matching::incompatibility(store, &printer, pkg.format, plate),
        "ams_mapping": mapping,
        "ams_mapping_why": matching::explain_mapping(plate, &mapping, status),
        "problems": matching::send_problems(plate, &printer, &mapping, status),
        "specialty_error": (!special.is_empty()).then(|| matching::specialty_error_message(&special)),
        "specialty_slots": special,
    })
}
