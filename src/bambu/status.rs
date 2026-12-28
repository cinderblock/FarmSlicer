//! A Bambu printer's state as reported over MQTT, and its summary as a
//! vendor-neutral [`PrinterStatus`].
//!
//! X1-class printers send a full `print` report about once a second; P1 and
//! A1 send only the fields that changed. We keep one merged report per printer
//! and fold every delta into it, so a partial report never resets fields it
//! didn't mention.

use serde_json::{Map, Value};

use crate::printer::status::{AmsUnit, HmsCode, PrinterStatus, Temperature, Tray, state};

/// Fold a `print` report (full or delta) into the merged report.
///
/// Objects merge key by key. Arrays of objects that carry an `"id"` (AMS
/// units) merge element by element: a delta element replaces the element
/// with the same id whole (an empty tray is sent as just its id, so merging
/// inside would keep the old spool) and new ids are appended; elements the
/// delta doesn't mention stay. Every other value replaces the old one.
pub fn merge(target: &mut Value, delta: &Value) {
    match (target, delta) {
        (Value::Object(t), Value::Object(d)) => {
            for (key, value) in d {
                match t.get_mut(key) {
                    Some(existing) => merge(existing, value),
                    None => {
                        t.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (Value::Array(t), Value::Array(d)) if is_id_array(t) && is_id_array(d) => {
            for element in d {
                let id = &element["id"];
                match t.iter_mut().find(|e| &e["id"] == id) {
                    Some(existing) => *existing = element.clone(),
                    None => t.push(element.clone()),
                }
            }
        }
        (t, d) => *t = d.clone(),
    }
}

fn is_id_array(items: &[Value]) -> bool {
    !items.is_empty() && items.iter().all(|e| e.get("id").is_some())
}

/// Bambu sends many numbers as strings ("tray_now": "255"); accept both.
fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn int(v: &Value) -> Option<i64> {
    num(v).map(|n| n as i64)
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// `print_error` for a print stopped by a person (0300_400C).
pub const PRINT_CANCELLED: i64 = 0x0300_400C;

/// The normalized state for a `gcode_state`; unknown ones give `None`.
fn normalize_state(gcode_state: &str, print_error: Option<i64>) -> Option<&'static str> {
    Some(match gcode_state {
        "IDLE" => state::IDLE,
        "PREPARE" => state::PREPARE,
        "RUNNING" => state::RUNNING,
        "PAUSE" => state::PAUSE,
        "FINISH" => state::FINISH,
        "FAILED" if print_error == Some(PRINT_CANCELLED) => state::CANCELLED,
        "FAILED" => state::FAILED,
        "SLICING" => state::SLICING,
        _ => return None,
    })
}

/// The UI's summary of a merged report.
pub fn summarize(
    online: bool,
    connection_error: Option<String>,
    updated_at: Option<String>,
    report: &Value,
) -> PrinterStatus {
    let r = report;
    // LAN starts report "project_file" or nothing: no name to go by.
    let job_key = text(&r["subtask_name"]).filter(|s| s != "project_file");
    let job_name = job_key
        .clone()
        .or_else(|| text(&r["gcode_file"]).map(|f| strip_print_ext(&f)));

    let mut nozzles = Vec::new();
    // H2D and other multi-extruder printers: device.extruder.info[].temp
    // packs target << 16 | current.
    if let Some(info) = r["device"]["extruder"]["info"].as_array() {
        for e in info {
            if let Some(packed) = int(&e["temp"]) {
                nozzles.push(Temperature {
                    current: (packed & 0xFFFF) as f64,
                    target: ((packed >> 16) & 0xFFFF) as f64,
                });
            }
        }
    }
    if nozzles.is_empty() {
        if let Some(current) = num(&r["nozzle_temper"]) {
            nozzles.push(Temperature {
                current,
                target: num(&r["nozzle_target_temper"]).unwrap_or(0.0),
            });
        }
    }

    let bed = num(&r["bed_temper"]).map(|current| Temperature {
        current,
        target: num(&r["bed_target_temper"]).unwrap_or(0.0),
    });

    let dual = nozzles.len() > 1;
    let ams = r["ams"]["ams"]
        .as_array()
        .map(|units| units.iter().filter_map(|u| ams_unit(u, dual)).collect())
        .unwrap_or_default();

    // External spools on dual-nozzle printers: one holder per nozzle, 255
    // the main (right) one's, 254 the deputy's (left).
    let external_nozzle = |t: &Value| match int(&t["id"]) {
        Some(255) if dual => Some(2),
        Some(254) if dual => Some(1),
        _ => None,
    };
    let mut external = Vec::new();
    if let Some(slots) = r["vir_slot"].as_array() {
        external.extend(slots.iter().filter_map(|t| tray(t, None, external_nozzle(t))));
    } else if r["vt_tray"].is_object() {
        external.extend(tray(&r["vt_tray"], None, external_nozzle(&r["vt_tray"])));
    }

    let hms = r["hms"]
        .as_array()
        .map(|codes| {
            codes
                .iter()
                .filter_map(|h| Some(HmsCode { attr: int(&h["attr"])?, code: int(&h["code"])?, message: None }))
                .collect()
        })
        .unwrap_or_default();

    let print_error = int(&r["print_error"]).filter(|&e| e != 0);
    let gcode_state = text(&r["gcode_state"]);
    PrinterStatus {
        printer_id: String::new(),
        online,
        connection_error,
        updated_at,
        state: gcode_state.as_deref().and_then(|s| normalize_state(s, print_error)).map(String::from),
        vendor_state: gcode_state,
        stage: int(&r["stg_cur"]),
        percent: int(&r["mc_percent"]),
        remaining_minutes: int(&r["mc_remaining_time"]),
        layer: int(&r["layer_num"]),
        total_layers: int(&r["total_layer_num"]),
        file_position: None,
        job_name,
        job_key,
        job_file: text(&r["gcode_file"]),
        message: None,
        print_error,
        print_error_message: None,
        hms,
        nozzles,
        bed,
        chamber: num(&r["chamber_temper"]),
        speed_level: int(&r["spd_lvl"]),
        speed_percent: int(&r["spd_mag"]),
        wifi_signal: text(&r["wifi_signal"]),
        nozzle_diameter: nozzle_diameter(r),
        ams,
        external,
        active_slot: active_slot(r),
        // Set by the link, which knows the model (`door_open`).
        door_open: None,
    }
}

/// The slot feeding the nozzle in use, numbered as [`tray`] numbers them.
/// Dual-nozzle printers say it per extruder: `state` bits 4-7 name the
/// extruder in use, and its `snow` is the AMS (bits 8-15) and the tray in it
/// (bits 0-7, 255 = nothing loaded). Their `tray_now` is only the tray's
/// place in its AMS. Elsewhere `tray_now` is the slot itself, 255 = nothing
/// loaded.
fn active_slot(r: &Value) -> Option<i64> {
    let extruder = &r["device"]["extruder"];
    if let Some(info) = extruder["info"].as_array().filter(|i| i.len() > 1) {
        let current = (int(&extruder["state"])? >> 4) & 0xF;
        let snow = int(&info.iter().find(|e| int(&e["id"]) == Some(current))?["snow"])?;
        return match ((snow >> 8) & 0xFF, snow & 0xFF) {
            (_, 255) => None,
            // AMS-HT units (128 and up) hold one tray; 254 and 255 are the
            // external holders.
            (unit, _) if unit >= 128 => Some(unit),
            (unit, index) => Some(unit * 4 + index),
        };
    }
    int(&r["ams"]["tray_now"]).filter(|&s| s != 255)
}

/// The nozzle, as Bambu Studio reads it (`DevNozzleSystemParser`): the
/// mounted nozzles of `device.nozzle.info` (ids 0 and 1; H2D and newer)
/// when they agree, else the top-level `nozzle_diameter` (a string or a
/// number), rounded to 0.1 mm. Two different nozzles name none: a profile
/// is for one size.
fn nozzle_diameter(r: &Value) -> Option<String> {
    let tenth = |mm: f64| crate::printer::status::nozzle_mm((mm * 10.0).round() / 10.0);
    if let Some(info) = r["device"]["nozzle"]["info"].as_array() {
        let sizes: Vec<f64> = info
            .iter()
            .filter(|n| matches!(int(&n["id"]), Some(0 | 1)))
            .filter_map(|n| num(&n["diameter"]))
            .filter(|&d| d > 0.0)
            .collect();
        if let Some(&first) = sizes.first() {
            return if sizes.iter().all(|&d| (d - first).abs() < 0.01) { tenth(first) } else { None };
        }
    }
    num(&r["nozzle_diameter"]).and_then(tenth)
}

/// The door, for models that report it, by serial prefix: X1 / X1C / X1E
/// in bit 23 of `home_flag` (a signed integer), H2 and P2S models in bit 23
/// of `stat` (a hex string); P1 and A1 have no door sensor. (As the Home
/// Assistant integration reads them: ha-bambulab `pybambu/models.py`.)
pub fn door_open(report: &Value, serial: &str) -> Option<bool> {
    const DOOR: i64 = 0x0080_0000;
    let prefix = serial.get(..3)?;
    match prefix {
        // X1C, X1E.
        "00M" | "03W" => int(&report["home_flag"]).map(|f| f & DOOR != 0),
        // H2D, H2S, P2S and the H2 family's newer members.
        "093" | "094" | "22E" | "239" | "31B" => text(&report["stat"])
            .and_then(|s| i64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
            .map(|f| f & DOOR != 0),
        _ => None,
    }
}

fn strip_print_ext(file: &str) -> String {
    let base = file.rsplit('/').next().unwrap_or(file);
    for ext in [".gcode.3mf", ".3mf", ".gcode"] {
        if let Some(stem) = base.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    base.to_string()
}

/// The nozzle an AMS unit feeds, from its `info` flags (hex; bits 8-11 are
/// the extruder, as Bambu's own device code reads them: 0 the main extruder,
/// the H2D's right nozzle; 1 the deputy, its left; 0xE not set up yet), in
/// the slicer's numbering: 1 left, 2 right.
fn ams_nozzle(info: &str) -> Option<i64> {
    let flags = u64::from_str_radix(info.trim(), 16).ok()?;
    match (flags >> 8) & 0xF {
        0 => Some(2),
        1 => Some(1),
        _ => None,
    }
}

fn ams_unit(u: &Value, dual: bool) -> Option<AmsUnit> {
    let id = int(&u["id"])?;
    let nozzle = if dual { u["info"].as_str().and_then(ams_nozzle) } else { None };
    let trays = u["tray"]
        .as_array()
        .map(|ts| ts.iter().filter_map(|t| tray(t, Some(id), nozzle)).collect())
        .unwrap_or_default();
    Some(AmsUnit {
        id,
        humidity: int(&u["humidity"]),
        nozzle,
        trays,
    })
}

fn tray(t: &Value, unit: Option<i64>, nozzle: Option<i64>) -> Option<Tray> {
    let index = int(&t["id"])?;
    let slot = match unit {
        // AMS-HT units are numbered from 128 and hold one tray.
        Some(u) if u >= 128 => u,
        Some(u) => u * 4 + index,
        None => index,
    };
    // -1 / "0" when the AMS doesn't know (spools without an RFID tag).
    // A tray that says it has no tag (all zeros) says 0 with a full spool in
    // it: that's not knowing either.
    let uuid = text(&t["tray_uuid"]);
    let untagged = uuid.as_ref().is_some_and(|u| u.chars().all(|c| c == '0'));
    let remain = int(&t["remain"]).filter(|r| !untagged && (0..=100).contains(r));
    let weight = int(&t["tray_weight"]).filter(|&w| w > 0);
    let mut tray = Tray {
        slot,
        unit,
        index,
        material: text(&t["tray_type"]),
        color: text(&t["tray_color"])
            .filter(|c| c.len() >= 6)
            .map(|c| format!("#{}", &c[..6])),
        name: text(&t["tray_sub_brands"]),
        filament_id: text(&t["tray_info_idx"]),
        tag: uuid.filter(|_| !untagged),
        weight_g: weight,
        remain,
        remain_g: remain.zip(weight).map(|(r, w)| (r * w + 50) / 100),
        nozzle_temp_min: int(&t["nozzle_temp_min"]),
        nozzle_temp_max: int(&t["nozzle_temp_max"]),
        nozzle,
        specialty: false,
        specialty_source: None,
        specialty_reason: None,
        spool: None,
    };
    crate::specialty::resolve_tray(&mut tray, None);
    Some(tray)
}

/// The `print` object of a report, if the message is a status push (not a
/// command echo).
pub fn status_push(message: &Value) -> Option<&Map<String, Value>> {
    let print = message.get("print")?.as_object()?;
    match print.get("command").and_then(Value::as_str) {
        Some("push_status") | None => Some(print),
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doors_by_model() {
        // Values seen from real printers (ha-bambulab's examples).
        let x1 = |flag: i64| json!({ "home_flag": flag });
        assert_eq!(door_open(&x1(-1066934785), "00M09A381800803"), Some(false));
        assert_eq!(door_open(&x1(-1058546177), "00M09A381800803"), Some(true));
        let h2 = |stat: &str| json!({ "stat": stat });
        assert_eq!(door_open(&h2("46258008"), "0948AD550300669"), Some(false));
        assert_eq!(door_open(&h2("46A58008"), "0948AD550300669"), Some(true));
        // P1S / A1: no door sensor, whatever the flags say.
        assert_eq!(door_open(&x1(-1058546177), "01P00A000000000"), None);
        assert_eq!(door_open(&json!({}), "00M09A381800803"), None);
    }
    use serde_json::json;

    #[test]
    fn deltas_keep_unmentioned_fields() {
        let mut report = json!({
            "gcode_state": "RUNNING", "mc_percent": 10, "nozzle_temper": 219.5,
            "ams": {"tray_now": "2", "ams": [{"id": "0", "humidity": "4", "tray": [
                {"id": "0", "tray_type": "PLA", "tray_color": "FF0000FF"},
                {"id": "1", "tray_type": "PETG", "tray_color": "00FF00FF"}
            ]}]}
        });
        merge(&mut report, &json!({"mc_percent": 11, "ams": {"tray_now": "1"}}));
        assert_eq!(report["gcode_state"], "RUNNING");
        assert_eq!(report["mc_percent"], 11);
        assert_eq!(report["nozzle_temper"], 219.5);
        assert_eq!(report["ams"]["tray_now"], "1");
        assert_eq!(report["ams"]["ams"][0]["tray"][1]["tray_type"], "PETG");
    }

    #[test]
    fn id_arrays_merge_by_element() {
        let mut report = json!({"ams": {"ams": [
            {"id": "0", "tray": [{"id": "0", "tray_type": "PLA"}, {"id": "1", "tray_type": "ABS"}]},
            {"id": "1", "tray": [{"id": "0", "tray_type": "TPU"}]}
        ]}});
        // Unit 0's tray 1 emptied. A delta carries a changed unit whole (an
        // empty tray is just its id) and the unit replaces the old one;
        // unit 1, not mentioned, stays.
        merge(&mut report, &json!({"ams": {"ams": [
            {"id": "0", "tray": [{"id": "0", "tray_type": "PLA"}, {"id": "1"}]}
        ]}}));
        let s = summarize(true, None, None, &report);
        assert_eq!(s.ams.len(), 2);
        assert_eq!(s.ams[0].trays[0].material.as_deref(), Some("PLA"));
        assert_eq!(s.ams[0].trays[1].material, None);
        assert_eq!(s.ams[1].trays[0].slot, 4);
    }

    #[test]
    fn ams_units_feed_a_nozzle_on_dual_nozzle_printers() {
        // Bits 8-11 of the hex `info`: 0 the main extruder (right), 1 the
        // deputy (left), 0xE not set up.
        assert_eq!(ams_nozzle("0003"), Some(2));
        assert_eq!(ams_nozzle("1003"), Some(2));
        assert_eq!(ams_nozzle("0103"), Some(1));
        assert_eq!(ams_nozzle("0E03"), None);
        assert_eq!(ams_nozzle("junk"), None);
        let report = json!({
            "device": {"extruder": {"info": [{"temp": 0}, {"temp": 0}]}},
            "ams": {"ams": [{"id": "0", "info": "0103", "tray": [{"id": "0", "tray_type": "PLA"}]},
                            {"id": "1", "info": "0003", "tray": []}]},
            "vir_slot": [{"id": "254", "tray_type": "TPU"}, {"id": "255", "tray_type": "PETG"}]
        });
        let s = summarize(true, None, None, &report);
        assert_eq!(s.ams.iter().map(|u| u.nozzle).collect::<Vec<_>>(), vec![Some(1), Some(2)]);
        // Trays feed their unit's nozzle; external spools their holder's.
        assert_eq!(s.ams[0].trays[0].nozzle, Some(1));
        assert_eq!(s.external.iter().map(|t| (t.slot, t.nozzle)).collect::<Vec<_>>(), vec![(254, Some(1)), (255, Some(2))]);
        // One nozzle: the field means nothing.
        let single = json!({"nozzle_temper": 20, "ams": {"ams": [{"id": "0", "info": "0103", "tray": [{"id": "0"}]}]},
                            "vt_tray": {"id": "254", "tray_type": "TPU"}});
        let s = summarize(true, None, None, &single);
        assert_eq!((s.ams[0].nozzle, s.ams[0].trays[0].nozzle, s.external[0].nozzle), (None, None, None));
    }

    #[test]
    fn nozzle_diameter_from_either_protocol() {
        let size = |r: Value| summarize(true, None, None, &r).nozzle_diameter;
        assert_eq!(size(json!({"nozzle_diameter": "0.4"})).as_deref(), Some("0.4"));
        assert_eq!(size(json!({"nozzle_diameter": 0.6000000238418579})).as_deref(), Some("0.6"));
        assert_eq!(size(json!({"nozzle_diameter": "0"})), None);
        assert_eq!(size(json!({})), None);
        // H2D: the mounted nozzles (ids 0, 1), over the old field.
        let both = |a: f64, b: f64| {
            json!({"nozzle_diameter": "0.4", "device": {"nozzle": {"info": [
                {"id": 0, "diameter": a, "type": "HS01"}, {"id": 1, "diameter": b, "type": "HS01"},
                {"id": 16, "diameter": 0.8, "type": "HS01"}
            ]}}})
        };
        assert_eq!(size(both(0.2, 0.2)).as_deref(), Some("0.2"));
        // Two sizes: no one profile fits.
        assert_eq!(size(both(0.2, 0.4)), None);
    }

    #[test]
    fn hms_list_is_replaced() {
        let mut report = json!({"hms": [{"attr": 1, "code": 2}]});
        merge(&mut report, &json!({"hms": []}));
        assert_eq!(report["hms"], json!([]));
    }

    #[test]
    fn summary_reads_strings_and_packed_temps() {
        let report = json!({
            "gcode_state": "RUNNING", "mc_percent": 42, "mc_remaining_time": 17,
            "layer_num": 5, "total_layer_num": 100,
            "subtask_name": "project_file", "gcode_file": "/sdcard/Bracket.gcode.3mf",
            "print_error": 0, "bed_temper": 55.0, "bed_target_temper": 55.0,
            "device": {"extruder": {"info": [{"id": 0, "temp": (220 << 16) | 218}]}},
            "ams": {"tray_now": "255", "ams": [{"id": "0", "info": "2001", "humidity": "3",
                "tray": [{"id": "2", "tray_type": "PLA", "tray_color": "0A0B0CFF", "remain": -1, "tray_weight": "1000",
                    "tray_info_idx": "GFA00", "tray_sub_brands": "PLA Basic"}]}]},
            "vt_tray": {"id": "254", "tray_type": "TPU", "tray_color": "000000FF", "remain": 37, "tray_weight": "1000"}
        });
        let s = summarize(true, None, None, &report);
        assert_eq!(s.job_name.as_deref(), Some("Bracket"));
        assert_eq!(s.print_error, None);
        assert_eq!(s.nozzles, vec![Temperature { current: 218.0, target: 220.0 }]);
        assert_eq!(s.active_slot, None);
        // One extruder: which nozzle an AMS feeds means nothing.
        assert_eq!(s.ams[0].nozzle, None);
        assert_eq!(s.ams[0].trays[0].slot, 2);
        assert_eq!(s.ams[0].trays[0].color.as_deref(), Some("#0A0B0C"));
        // What the spool is, for matching it to a profile.
        assert_eq!(s.ams[0].trays[0].filament_id.as_deref(), Some("GFA00"));
        assert_eq!(s.ams[0].trays[0].name.as_deref(), Some("PLA Basic"));
        assert_eq!(s.external[0].filament_id, None);
        assert_eq!((s.ams[0].trays[0].remain, s.ams[0].trays[0].remain_g), (None, None));
        assert_eq!(s.external[0].slot, 254);
        // Percent of the spool's weight, in grams.
        assert_eq!((s.external[0].remain, s.external[0].remain_g), (Some(37), Some(370)));
        assert!(!s.ams[0].trays[0].specialty);

        // Tagged spools say what's left; one without a tag says 0.
        let spool = |uuid: &str, remain: i64| {
            tray(&json!({"id": "0", "tray_type": "PLA", "tray_uuid": uuid, "remain": remain, "tray_weight": "1000"}), Some(0), None).unwrap()
        };
        let tagged = spool("0123456789ABCDEF0123456789ABCDEF", 0);
        assert_eq!((tagged.tag.is_some(), tagged.remain), (true, Some(0)));
        let plain = spool("00000000000000000000000000000000", 0);
        assert_eq!((plain.tag, plain.remain, plain.remain_g), (None, None, None));

        // Specialty filaments auto-detect on summarize.
        let glow_report = json!({
            "ams": {"ams": [{"id": "0", "tray": [
                {"id": "0", "tray_type": "PLA", "tray_color": "00FF00FF", "remain": 83, "tray_weight": "1000",
                 "tray_info_idx": "GFA12", "tray_sub_brands": "PLA Glow"}
            ]}]}
        });
        let g = summarize(true, None, None, &glow_report);
        assert!(g.ams[0].trays[0].specialty);
        assert_eq!(g.ams[0].trays[0].specialty_source.as_deref(), Some("auto"));
        assert_eq!(g.ams[0].trays[0].specialty_reason.as_deref(), Some("PLA Glow"));
    }

    #[test]
    fn dual_nozzle_printers_name_the_ams_in_use() {
        let h2d = |state: i64, right: i64, left: i64| {
            let report = json!({
                "device": {"extruder": {"state": state, "info": [
                    {"id": 0, "snow": right, "temp": 18}, {"id": 1, "snow": left, "temp": 19}]}},
                "ams": {"tray_now": "1", "ams": []}
            });
            summarize(true, None, None, &report).active_slot
        };
        // Idle, as a real H2D reports it: the left extruder (1) in use.
        assert_eq!(h2d(33042, 65535, 65279), None);
        // Fourth AMS, second tray: slot 13, though `tray_now` says 1.
        assert_eq!(h2d(33042, 65535, 0x0301), Some(13));
        // The right nozzle in use.
        assert_eq!(h2d(0x8102, 0x0002, 0x0301), Some(2));
        // An AMS HT, and an external holder with a spool.
        assert_eq!(h2d(33042, 65535, 0x8000), Some(128));
        assert_eq!(h2d(0x8102, 0xFF00, 0x0301), Some(255));
        // One nozzle: the slot itself.
        assert_eq!(summarize(true, None, None, &json!({"ams": {"tray_now": "13"}})).active_slot, Some(13));
    }

    #[test]
    fn states_are_normalized() {
        let s = |report| summarize(true, None, None, &report);
        assert_eq!(s(json!({"gcode_state": "RUNNING"})).state.as_deref(), Some("RUNNING"));
        let stopped = s(json!({"gcode_state": "FAILED", "print_error": PRINT_CANCELLED}));
        assert_eq!(stopped.state.as_deref(), Some("CANCELLED"));
        assert_eq!(stopped.vendor_state.as_deref(), Some("FAILED"));
        assert_eq!(s(json!({"gcode_state": "FAILED", "print_error": 0x0500_4038})).state.as_deref(), Some("FAILED"));
        let odd = s(json!({"gcode_state": "INIT", "subtask_name": "project_file"}));
        assert_eq!((odd.state, odd.vendor_state.as_deref(), odd.job_key), (None, Some("INIT"), None));
    }

    #[test]
    fn command_echoes_are_not_status() {
        assert!(status_push(&json!({"print": {"command": "push_status", "mc_percent": 1}})).is_some());
        assert!(status_push(&json!({"print": {"command": "project_file", "result": "success"}})).is_none());
        assert!(status_push(&json!({"info": {"command": "get_version"}})).is_none());
    }
}
