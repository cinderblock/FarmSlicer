//! Sending jobs to printers: checks, the upload and start, and following the
//! print through the printer's reports.
//!
//! A print goes uploading → starting → printing ⇄ paused → finished |
//! failed | cancelled. The upload and start run in a background task; the
//! tracker ([`track`]) moves prints along as their printer reports.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::db::PrintRecord;
use crate::matching::sent_as;
use crate::package::{PackageFormat, Plate};
use crate::printer::status::{PrinterStatus, state};
use crate::printer::{Protocol, protocol_of};
use crate::server::AppState;

/// A print the printer hasn't picked up this long after the start command
/// is given up on.
const START_DEADLINE_SECS: i64 = 180;

/// Options for a print, as the send dialog offers them.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PrintOptions {
    #[serde(default = "yes")]
    pub bed_leveling: bool,
    #[serde(default = "yes")]
    pub flow_calibration: bool,
    #[serde(default = "yes")]
    pub vibration_calibration: bool,
    #[serde(default)]
    pub timelapse: bool,
    #[serde(default)]
    pub layer_inspect: bool,
}

fn yes() -> bool {
    true
}

impl Default for PrintOptions {
    fn default() -> Self {
        Self {
            bed_leveling: true,
            flow_calibration: true,
            vibration_calibration: true,
            timelapse: false,
            layer_inspect: false,
        }
    }
}

// -- Rules -----------------------------------------------------------------------

fn minutes_text(m: u32) -> String {
    match (m / 60, m % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

/// Why `plate` breaks `rules` (empty = it doesn't).
pub fn rule_violations(rules: &crate::groups::PrintRules, plate: &Plate) -> Vec<String> {
    let mut out = Vec::new();
    // The time the G-code check settled on: the package's own, unless its
    // G-code takes clearly longer.
    if let (Some(max), Some(secs)) = (rules.max_minutes, crate::gcode::effective_time(plate)) {
        let minutes = (secs / 60.0).ceil() as u32;
        if minutes > max {
            out.push(format!(
                "takes {}; the limit is {}",
                minutes_text(minutes),
                minutes_text(max)
            ));
        }
    }
    if let Some(allowed) = &rules.materials {
        for f in &plate.filaments {
            if !allowed.iter().any(|a| a.trim().eq_ignore_ascii_case(f.material.trim())) {
                out.push(format!("{} isn't allowed (allowed: {})", f.material, allowed.join(", ")));
            }
        }
    }
    out.dedup();
    out
}

// -- Sending ---------------------------------------------------------------------

/// How far a send has got, as the driver reports it.
pub enum SendStep {
    /// Upload progress in percent.
    Uploading(i64),
    /// Uploaded; the start command goes out.
    Starting,
}

/// The colour of the spool each filament is mapped to; `None` when no
/// mapped tray says one.
fn spool_colors(mapping: &[i64], status: &PrinterStatus) -> Option<Vec<Option<String>>> {
    let trays = status.loaded_trays();
    let colors: Vec<Option<String>> =
        mapping.iter().map(|slot| trays.iter().find(|t| t.slot == *slot).and_then(|t| t.color.clone())).collect();
    colors.iter().any(Option::is_some).then_some(colors)
}

/// Upload and start `print` (already recorded, status `uploading`) in the
/// background.
pub fn spawn_send(state: Arc<AppState>, print: PrintRecord, package_path: String, plate: Plate, mapping: Vec<i64>, options: PrintOptions) {
    // Trays change afterwards: what the filaments are is known now.
    let status = print.printer_id.as_deref().and_then(|p| state.printers.status(p));
    if let Some(colors) = status.and_then(|s| spool_colors(&mapping, &s)) {
        state.db.set_print_filament_colors(&print.id, &serde_json::to_string(&colors).expect("colours serialize"));
    }
    tokio::spawn(async move {
        if let Err(e) = send(&state, &print, &package_path, &plate, &mapping, &options).await {
            eprintln!("Print {} ({} on {}): {e}", print.id, print.name, print.printer_name);
            state.db.update_print(&print.id, "failed", None, Some(&e));
            crate::incidents::print_failed(&state, &print, &e);
            crate::queue::print_ended(&state, &print, "failed");
            crate::events::print_status(&state, &print.id, "failed");
        }
    });
}

async fn send(
    state: &Arc<AppState>,
    print: &PrintRecord,
    package_path: &str,
    plate: &Plate,
    mapping: &[i64],
    options: &PrintOptions,
) -> Result<(), String> {
    let printer = print
        .printer_id
        .as_deref()
        .and_then(|id| state.db.get_printer(id))
        .ok_or("the printer was removed")?;
    // Other firmware takes the plate's G-code, out of a project if need be.
    let path = std::path::PathBuf::from(package_path);
    let index = plate.index;
    let plain = sent_as(&printer, PackageFormat::Bambu3mf) == PackageFormat::Gcode;
    let data = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let format = crate::package::sniff(&path)?;
        if plain {
            crate::package::plate_gcode(&path, format, index)
        } else {
            std::fs::read(&path).map_err(|e| format!("can't read the package: {e}"))
        }
    })
    .await
    .map_err(|e| format!("can't read the package: {e}"))??;
    println!(
        "Print {}: uploading {} ({} bytes) to {} at {}",
        print.id,
        print.file_name,
        data.len(),
        printer.name,
        printer.address
    );

    let db = state.db.clone();
    let id = print.id.clone();
    let mut last = -1i64;
    let mut step = move |step: SendStep| match step {
        SendStep::Uploading(pct) => {
            if pct / 5 != last / 5 {
                last = pct;
                db.update_print(&id, "uploading", Some(pct), None);
            }
        }
        SendStep::Starting => {
            db.update_print(&id, "starting", Some(0), None);
        }
    };
    match protocol_of(&printer) {
        Some(Protocol::Bambu) => {
            crate::bambu::send::send(state, &printer, print, &data, plate, mapping, options, &mut step).await
        }
        Some(Protocol::Moonraker) => crate::moonraker::send(state, &printer, print, &data, &mut step).await,
        Some(Protocol::OctoPrint) => crate::octoprint::send(state, &printer, print, &data, &mut step).await,
        Some(Protocol::PrusaLink) => crate::prusalink::send(state, &printer, print, &data, &mut step).await,
        Some(Protocol::Sdcp) => crate::sdcp::send(state, &printer, print, &data, plate, options, &mut step).await,
        None => Err(format!("FarmSlicer can't send prints to {} printers", printer.protocol)),
    }
}

/// Has the printer picked `print` up?
pub(crate) fn started_on_printer(state: &AppState, print: &PrintRecord) -> bool {
    print
        .printer_id
        .as_deref()
        .and_then(|id| state.printers.status(id))
        .is_some_and(|s| {
            match_print(print, &s) != Match::Other
                && matches!(s.state.as_deref(), Some(state::PREPARE | state::RUNNING | state::PAUSE))
        })
}

// -- Tracking --------------------------------------------------------------------

/// The job name we send (and the printer shows): the file's stem, unique per
/// print.
pub fn task_name(print: &PrintRecord) -> String {
    let name = &print.file_name;
    [PackageFormat::Bambu3mf, PackageFormat::Gcode]
        .iter()
        .find_map(|f| name.strip_suffix(f.extension()))
        .unwrap_or(name)
        .to_string()
}

#[derive(Debug, PartialEq)]
enum Match {
    /// The report names this print.
    Ours,
    /// The report names no job we can tell apart (LAN starts may report
    /// "project_file" or nothing).
    Unnamed,
    /// The report names another job.
    Other,
}

/// Is the printer's current job this print? The file we sent, or the unique
/// job name (Bambu printers report the extracted plate as the file,
/// `/data/Metadata/plate_1.gcode`, so the name is what identifies it there).
fn match_print(print: &PrintRecord, status: &PrinterStatus) -> Match {
    if status.job_file.as_deref().is_some_and(|f| f.contains(&print.file_name)) {
        return Match::Ours;
    }
    match status.job_key.as_deref() {
        Some(s) if s == task_name(print) => Match::Ours,
        None => Match::Unnamed,
        Some(_) => Match::Other,
    }
}

/// What a printer report means for one of our prints on it: the new status,
/// progress and error, or None to leave it alone.
pub fn transition(print: &PrintRecord, status: &PrinterStatus) -> Option<(&'static str, Option<i64>, Option<String>)> {
    if !status.online {
        return None;
    }
    let state = status.state.as_deref().unwrap_or("");
    let started = matches!(print.status.as_str(), "printing" | "paused");
    match match_print(print, status) {
        // Until the printer picks our file up it still reports the previous
        // job, which may be unnamed too: an unnamed report only starts our
        // print (it is the one just sent), it can't finish a print not yet
        // seen running.
        Match::Unnamed if !started => {
            return matches!(state, state::PREPARE | state::RUNNING).then(|| ("printing", status.percent, None));
        }
        // Bambu printers switch the job name to the new job a moment before
        // the state leaves the previous job's FINISH/FAILED: a print not yet
        // seen running can only start.
        Match::Ours if !started => {
            return match state {
                state::PREPARE | state::RUNNING | state::SLICING => Some(("printing", status.percent, None)),
                state::PAUSE => Some(("paused", status.percent, None)),
                _ => None,
            };
        }
        Match::Ours | Match::Unnamed => {}
        Match::Other => {
            if started && matches!(state, state::PREPARE | state::RUNNING | state::PAUSE) {
                return Some(("failed", None, Some("another print replaced it on the printer".to_string())));
            }
            return None;
        }
    }
    match state {
        state::PREPARE | state::RUNNING | state::SLICING => Some(("printing", status.percent, None)),
        state::PAUSE => Some(("paused", status.percent, None)),
        state::FINISH => Some(("finished", Some(100), None)),
        state::CANCELLED => Some(("cancelled", None, None)),
        state::FAILED => Some((
            "failed",
            None,
            Some(match (status.print_error, &status.message) {
                (Some(code), _) => {
                    let code = format!("printer error {:04X}_{:04X}", (code >> 16) & 0xFFFF, code & 0xFFFF);
                    match &status.print_error_message {
                        Some(text) => format!("{code}: {text}"),
                        None => code,
                    }
                }
                (None, Some(message)) => format!("the printer reported the print as failed: {message}"),
                (None, None) => "the printer reported the print as failed".to_string(),
            }),
        )),
        state::IDLE if matches!(print.status.as_str(), "printing" | "paused") => {
            Some(("cancelled", None, Some("the printer went idle before finishing".to_string())))
        }
        _ => None,
    }
}

/// Printer errors that say the bed or the door wasn't ready for a print
/// (objects left on the plate, no plate, the door open), not that the plate
/// failed. Bambu codes (their texts: src/bambu/hms.rs): 0300_404B the front door
/// or top cover was open; 0C00_8017 / 0500_806E / 0300_8017 foreign objects
/// on the plate; 0300_8019 no build plate.
pub fn bed_not_ready(print_error: i64) -> bool {
    const CODES: &[i64] = &[0x0300_404B, 0x0C00_8017, 0x0500_806E, 0x0300_8017, 0x0300_8019];
    CODES.contains(&print_error)
}

/// Did a print end because the printer refused to start on a bed that
/// wasn't ready? (Its error as `transition` writes it: "printer error
/// XXXX_YYYY...".)
pub fn refused_start(error: Option<&str>) -> bool {
    error
        .and_then(|e| e.strip_prefix("printer error "))
        .and_then(|e| e.get(..9))
        .and_then(|code| i64::from_str_radix(&code.replace('_', ""), 16).ok())
        .is_some_and(bed_not_ready)
}

/// The layer `print` is on by this report, if the printer is printing it.
/// (0 is the start sequence; an unnamed report could be another job's.)
fn layer_of(print: &PrintRecord, status: &PrinterStatus) -> Option<i64> {
    let printing = status.online
        && status.state.as_deref() == Some(state::RUNNING)
        && matches!(print.status.as_str(), "printing" | "paused")
        && match_print(print, status) == Match::Ours;
    status.layer.filter(|n| printing && *n > 0)
}

/// The layer each running print was last seen on.
type LayersSeen = HashMap<String, i64>;

/// Note when a print's layers begin (src/db/layers.rs).
fn follow_layer(state: &AppState, seen: &mut LayersSeen, print: &PrintRecord, status: &PrinterStatus) {
    let Some(layer) = layer_of(print, status) else { return };
    let before = seen.insert(print.id.clone(), layer);
    if before == Some(layer) {
        return;
    }
    let now = chrono::Utc::now().timestamp();
    if before.is_none() {
        state.db.forget_old_layers(now);
    }
    state.db.record_layer(&print.id, layer, now);
}

fn apply(state: &AppState, status: &PrinterStatus, seen: &mut LayersSeen) {
    for print in state.db.list_prints(Some(&status.printer_id), true, 20) {
        follow_layer(state, seen, &print, status);
        // The background task owns uploads.
        if print.status == "uploading" {
            continue;
        }
        // Errors the printer raises while it prints our job.
        if matches!(print.status.as_str(), "printing" | "paused") && match_print(&print, status) == Match::Ours {
            crate::incidents::printer_errors(state, &print, status);
        }
        if let Some((new_status, progress, error)) = transition(&print, status) {
            if new_status == "failed" && print.status != "failed" {
                crate::incidents::print_failed(state, &print, error.as_deref().unwrap_or("the print failed"));
            }
            if state.db.update_print(&print.id, new_status, progress, error.as_deref()) && new_status != print.status {
                if new_status == "failed" && status.print_error.is_some_and(bed_not_ready) {
                    // Not the plate's failure: it goes back in the queue,
                    // and the printer waits for its bed to be cleared.
                    crate::queue::bed_not_ready(state, &print);
                } else if matches!(new_status, "finished" | "failed" | "cancelled") {
                    seen.remove(&print.id);
                    crate::outcomes::record_automatic(state, &print, new_status, error.as_deref());
                    crate::queue::print_ended(state, &print, new_status);
                    crate::dispatch::poke(state);
                }
                if new_status != "paused" && !(new_status == "printing" && print.status == "paused") {
                    crate::events::print_status(state, &print.id, new_status);
                }
                println!(
                    "Print {} ({} on {}): {} -> {new_status}{}",
                    print.id,
                    print.name,
                    print.printer_name,
                    print.status,
                    error.map(|e| format!(" ({e})")).unwrap_or_default()
                );
            }
        }
    }
}

/// Follow every active print through its printer's reports, and give up on
/// prints the printer never picked up.
pub async fn track(state: Arc<AppState>) {
    let mut events = state.printers.subscribe();
    let mut seen = LayersSeen::new();
    let mut sweep = tokio::time::interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(status) => apply(&state, &status, &mut seen),
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    for status in state.printers.statuses() {
                        apply(&state, &status, &mut seen);
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
            },
            _ = sweep.tick() => {
                for print in state.db.list_prints(None, true, 200) {
                    if print.status == "starting" && age_secs(&print.updated_at) > START_DEADLINE_SECS {
                        state.db.update_print(&print.id, "failed", None, Some("the printer never started this print"));
                        crate::incidents::print_failed(&state, &print, "the printer never started this print");
                        crate::queue::print_ended(&state, &print, "failed");
                        eprintln!("Print {}: never started on {}; giving up", print.id, print.printer_name);
                    }
                    // A print whose upload task died with the process.
                    if print.status == "uploading" && age_secs(&print.updated_at) > 15 * 60 {
                        state.db.update_print(&print.id, "failed", None, Some("the upload was interrupted"));
                        crate::queue::print_ended(&state, &print, "failed");
                    }
                }
            }
        }
    }
}

fn age_secs(sqlite_time: &str) -> i64 {
    chrono::NaiveDateTime::parse_from_str(sqlite_time, "%Y-%m-%d %H:%M:%S")
        .map(|t| (chrono::Utc::now().naive_utc() - t).num_seconds())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package::FilamentUse;
    use crate::printer::status::{AmsUnit, Tray};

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

    #[test]
    fn a_print_remembers_its_spools_colours() {
        let s = status_with(vec![tray(0, "PLA", "#C12E1F"), tray(1, "PLA-S", "#FFFFFF")]);
        assert_eq!(spool_colors(&[1, -1, 0], &s), Some(vec![Some("#FFFFFF".into()), None, Some("#C12E1F".into())]));
        // No mapping (other firmware), or slots nobody reports: nothing known.
        assert_eq!(spool_colors(&[], &s), None);
        assert_eq!(spool_colors(&[7], &s), None);
    }

    #[test]
    fn a_layer_counts_only_while_the_printer_prints_it() {
        let mut s = status_with(vec![]);
        s.state = Some(state::RUNNING.into());
        s.layer = Some(7);
        let print = record("printing");
        s.job_file = Some(print.file_name.clone());
        assert_eq!(layer_of(&print, &s), Some(7));
        // The start sequence, a pause, another job, a print not seen running yet.
        assert_eq!(layer_of(&print, &PrinterStatus { layer: Some(0), ..s.clone() }), None);
        assert_eq!(layer_of(&print, &PrinterStatus { state: Some(state::PAUSE.into()), ..s.clone() }), None);
        assert_eq!(layer_of(&print, &PrinterStatus { job_file: Some("other.gcode.3mf".into()), ..s.clone() }), None);
        assert_eq!(layer_of(&record("starting"), &s), None);
    }

    fn record(status: &str) -> PrintRecord {
        PrintRecord {
            id: "1a2b3c4d".into(),
            job_id: None,
            plate: 1,
            printer_id: Some("p".into()),
            printer_name: "P".into(),
            user_id: None,
            username: None,
            group_id: None,
            file_name: "Bracket-1a2b3c4d.gcode.3mf".into(),
            name: "Bracket".into(),
            ams_mapping: None,
            filament_colors: None,
            options: None,
            approval_reason: None,
            decided_by: None,
            safety_review: false,
            allow_specialty: false,
            status: status.into(),
            progress: 0,
            error: None,
            created_at: String::new(),
            uploaded_at: None,
            started_at: None,
            finished_at: None,
            updated_at: String::new(),
            outcome: None,
            outcome_by: None,
            outcome_at: None,
            outcome_note: None,
        }
    }

    /// A report as Bambu printers send it: the plate as the file, the job
    /// as its name.
    fn report(state: &str, subtask: Option<&str>, error: Option<i64>) -> PrinterStatus {
        let mut s = PrinterStatus::offline("p", None);
        s.online = true;
        s.state = Some(state.into());
        s.job_file = Some("/data/Metadata/plate_1.gcode".into());
        s.job_key = subtask.map(String::from);
        s.percent = Some(40);
        s.print_error = error;
        s
    }

    #[test]
    fn transitions_follow_the_printer() {
        let ours = Some("Bracket-1a2b3c4d");
        let starting = record("starting");
        assert_eq!(task_name(&starting), "Bracket-1a2b3c4d");
        // The previous job is still on show: wait.
        assert_eq!(transition(&starting, &report("FINISH", Some("Rail Section"), None)), None);
        // Seen on an X1C: our name with the previous job's FINISH, for a second.
        assert_eq!(transition(&starting, &report("FINISH", ours, None)), None);
        assert_eq!(transition(&starting, &report("CANCELLED", ours, None)), None);
        assert_eq!(transition(&starting, &report("RUNNING", ours, None)).unwrap().0, "printing");
        let printing = record("printing");
        assert_eq!(transition(&printing, &report("PAUSE", ours, None)).unwrap().0, "paused");
        assert_eq!(transition(&printing, &report("FINISH", ours, None)).unwrap().0, "finished");
        assert_eq!(transition(&printing, &report("CANCELLED", ours, None)).unwrap().0, "cancelled");
        let failed = transition(&printing, &report("FAILED", ours, Some(0x0500_4038))).unwrap();
        assert_eq!((failed.0, failed.2.as_deref()), ("failed", Some("printer error 0500_4038")));
        assert_eq!(transition(&printing, &report("RUNNING", Some("Other job"), None)).unwrap().0, "failed");
    }

    #[test]
    fn unnamed_reports_only_start_a_print() {
        let starting = record("starting");
        // A finished, unnamed previous job must not finish our new print.
        assert_eq!(transition(&starting, &report("FINISH", None, None)), None);
        assert_eq!(transition(&starting, &report("PREPARE", None, None)).unwrap().0, "printing");
        // Once running, the unnamed job is ours.
        let printing = record("printing");
        assert_eq!(transition(&printing, &report("FINISH", None, None)).unwrap().0, "finished");
    }

    #[test]
    fn rules_name_what_they_break() {
        use crate::groups::PrintRules;
        let mut p = plate(vec![(1, "PLA", "#FFFFFF"), (2, "PETG", "#000000")]);
        p.print_time_sec = Some(4.0 * 3600.0 + 61.0);
        let rules = PrintRules { max_minutes: Some(240), materials: Some(vec!["pla".into(), "PLA-CF".into()]) };
        let v = rule_violations(&rules, &p);
        assert_eq!(v, vec![
            "takes 4 h 2 min; the limit is 4 h".to_string(),
            "PETG isn't allowed (allowed: pla, PLA-CF)".to_string(),
        ]);
        assert!(rule_violations(&PrintRules::default(), &p).is_empty());
    }

    #[test]
    fn a_bed_that_wasnt_ready_isnt_a_failed_plate() {
        assert!(bed_not_ready(0x0300_404B), "door open at the start");
        assert!(bed_not_ready(0x0C00_8017), "foreign objects on the plate");
        assert!(!bed_not_ready(0x0500_4038), "a real failure");
        assert!(refused_start(Some("printer error 0300_404B: the front door is open")));
        assert!(!refused_start(Some("printer error 0500_4038")));
        assert!(!refused_start(Some("the upload was interrupted")));
    }
}
