//! Printers: the farm's printer list (admins manage it) and their live status.
//!
//! A printer's LAN access code is write-only: no response ever carries it,
//! only whether one is set. Serial numbers are shown to admins only.
//!
//! Its plate and nozzle (`/equipment`) may also be changed by whoever the
//! site setting `equipment_editors` names (src/equipment.rs).

use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use axum::http::{HeaderName, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::get;
use axum::{Extension, Json, Router};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;

use crate::permissions::Cap;
use crate::auth::{self, CurrentUser};
use crate::camera::{CameraKind, CameraSource, Frame, PreviewPriority, Subscription, ViewerMode};
use crate::db::Printer;
use crate::groups::{Tree, Viewer};
use crate::printer::{Protocol, protocol_of};
use crate::server::AppState;

type ApiError = (StatusCode, Json<Value>);

/// When a snapshot was taken (UTC, ISO 8601).
pub const TAKEN_AT: HeaderName = HeaderName::from_static("x-taken-at");

fn not_found() -> ApiError {
    (StatusCode::NOT_FOUND, Json(json!({"error": "no such printer"})))
}

fn view(state: &AppState, p: &Printer, tree: &Tree, viewer: &Viewer) -> Value {
    let admin = viewer.can(Cap::PrintersManage);
    let editors = crate::equipment::editors(state);
    json!({
        "id": p.id,
        "name": p.name,
        "machine_profile": p.machine_profile,
        "nozzle_diameter": p.nozzle_diameter,
        // The machine preset to slice with: that model with that nozzle.
        "machine_preset": state.profile_store.resolve_machine_variant(&p.machine_profile, &p.nozzle_diameter),
        "protocol": p.protocol,
        // null: a protocol FarmSlicer doesn't speak (yet).
        "capabilities": protocol_of(p).map(|proto| proto.capabilities()),
        "address": p.address,
        "serial_number": if admin { Some(&p.serial_number) } else { None },
        "access_code_set": !p.access_code.is_empty(),
        // Its connection settings are complete (FarmSlicer is linked to it).
        "configured": state.printers.handle(&p.id).is_some(),
        "current_job": p.current_job,
        "area": p.area,
        "plate_type": p.plate_type,
        // The printer reports its nozzle itself (nobody sets it).
        "nozzle_reported": crate::equipment::reported_nozzle(state, &p.id).is_some(),
        // The viewer may change its plate (and nozzle, unless reported).
        "can_set_equipment": crate::equipment::may_set(state, &editors, tree, viewer, p),
        "nozzle_priority": p.nozzle_priority,
        // How it takes the queue (src/dispatch.rs).
        "dispatch": crate::dispatch::view(state, &p.id),
    })
}

/// Reconnect printers after any change to the table.
fn resync(state: &AppState) {
    state.printers.sync(&state.db.list_printers());
}

async fn list_printers(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
) -> Json<Value> {
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    let printers: Vec<Value> = state.db.list_printers().iter().map(|p| view(&state, p, &tree, &viewer)).collect();
    Json(json!(printers))
}

#[derive(Deserialize)]
struct CreatePrinter {
    name: String,
    machine_profile: Option<String>,
    nozzle_diameter: Option<String>,
    protocol: Option<String>,
    address: Option<String>,
    serial_number: Option<String>,
    access_code: Option<String>,
    area: Option<String>,
    plate_type: Option<String>,
    nozzle_priority: Option<String>,
}

fn check_plate(plate: Option<&str>) -> Result<(), ApiError> {
    match plate.map(str::trim) {
        None | Some("") => Ok(()),
        Some(p) if crate::matching::BED_TYPES.contains(&p) => Ok(()),
        Some(p) => Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!("unknown plate type {p:?}; one of {}", crate::matching::BED_TYPES.join(", "))})),
        )),
    }
}

fn check_nozzle_priority(priority: Option<&str>) -> Result<(), ApiError> {
    match priority {
        Some(p) if crate::nozzles::Priority::parse(p).is_none() => Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"error": format!(
                "unknown nozzle priority {p:?}; one of {}",
                crate::nozzles::PRIORITY_VALUES.iter().filter(|v| !v.is_empty()).copied().collect::<Vec<_>>().join(", ")
            )})),
        )),
        _ => Ok(()),
    }
}

async fn create_printer(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Json(body): Json<CreatePrinter>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    auth::require(&user, Cap::PrintersManage)?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err((StatusCode::BAD_REQUEST, Json(json!({"error": "name is required"}))));
    }
    check_plate(body.plate_type.as_deref())?;
    check_nozzle_priority(body.nozzle_priority.as_deref())?;
    let printer = state.db.create_printer(
        name,
        body.machine_profile.as_deref().unwrap_or(""),
        body.nozzle_diameter.as_deref().unwrap_or(""),
        body.protocol.as_deref().unwrap_or("bambu"),
        body.address.as_deref().unwrap_or("").trim(),
        body.serial_number.as_deref().unwrap_or("").trim(),
        body.access_code.as_deref().unwrap_or("").trim(),
        body.area.as_deref().unwrap_or("").trim(),
        body.plate_type.as_deref().unwrap_or("").trim(),
        body.nozzle_priority.as_deref().unwrap_or("").trim(),
    );
    resync(&state);
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    Ok((StatusCode::CREATED, Json(view(&state, &printer, &tree, &viewer))))
}

/// Fields left out stay as they are; `access_code: ""` clears the code.
#[derive(Deserialize)]
struct UpdatePrinter {
    name: Option<String>,
    machine_profile: Option<String>,
    nozzle_diameter: Option<String>,
    protocol: Option<String>,
    address: Option<String>,
    serial_number: Option<String>,
    access_code: Option<String>,
    area: Option<String>,
    plate_type: Option<String>,
    nozzle_priority: Option<String>,
}

async fn update_printer(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<UpdatePrinter>,
) -> Result<Json<Value>, ApiError> {
    auth::require(&user, Cap::PrintersManage)?;
    if body.name.as_deref().is_some_and(|n| n.trim().is_empty()) {
        return Err((StatusCode::BAD_REQUEST, Json(json!({"error": "name can't be empty"}))));
    }
    check_plate(body.plate_type.as_deref())?;
    check_nozzle_priority(body.nozzle_priority.as_deref())?;
    if let Some(n) = body.nozzle_diameter.as_deref() {
        not_reported_otherwise(&state, &id, n)?;
    }
    let trimmed = |v: &Option<String>| v.as_deref().map(str::trim).map(String::from);
    let printer = state
        .db
        .update_printer(
            &id,
            trimmed(&body.name).as_deref(),
            body.machine_profile.as_deref(),
            body.nozzle_diameter.as_deref(),
            body.protocol.as_deref(),
            trimmed(&body.address).as_deref(),
            trimmed(&body.serial_number).as_deref(),
            trimmed(&body.access_code).as_deref(),
            trimmed(&body.area).as_deref(),
            trimmed(&body.plate_type).as_deref(),
            trimmed(&body.nozzle_priority).as_deref(),
        )
        .ok_or_else(not_found)?;
    state.cameras.invalidate(&id);
    resync(&state);
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    Ok(Json(view(&state, &printer, &tree, &viewer)))
}

/// A nozzle the printer reports can't be set to anything else.
fn not_reported_otherwise(state: &AppState, id: &str, nozzle: &str) -> Result<(), ApiError> {
    match crate::equipment::reported_nozzle(state, id) {
        Some(r) if r != nozzle.trim() => Err((
            StatusCode::CONFLICT,
            Json(json!({"error": format!("the printer reports a {r} mm nozzle itself")})),
        )),
        _ => Ok(()),
    }
}

/// What someone fitted: fields left out stay as they are.
#[derive(Deserialize)]
struct Equipment {
    plate_type: Option<String>,
    nozzle_diameter: Option<String>,
}

/// `POST /api/printers/{id}/equipment`: the plate (or nozzle) was swapped.
async fn set_equipment(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<Equipment>,
) -> Result<Json<Value>, ApiError> {
    let printer = state.db.get_printer(&id).ok_or_else(not_found)?;
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    if !crate::equipment::may_set(&state, &crate::equipment::editors(&state), &tree, &viewer, &printer) {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({"error": format!("you can't change what {} has fitted; ask its operators", printer.name)})),
        ));
    }
    let plate = body.plate_type.as_deref().map(str::trim);
    if plate == Some("") {
        return Err((StatusCode::BAD_REQUEST, Json(json!({"error": "name the plate"}))));
    }
    check_plate(plate)?;
    let nozzle = match body.nozzle_diameter.as_deref().map(str::trim) {
        None => None,
        Some(n) => Some(
            n.parse::<f64>()
                .ok()
                .and_then(crate::printer::status::nozzle_mm)
                .ok_or_else(|| (StatusCode::BAD_REQUEST, Json(json!({"error": format!("not a nozzle size: {n:?}")}))))?,
        ),
    };
    if let Some(n) = &nozzle {
        not_reported_otherwise(&state, &id, n)?;
    }
    let mut changed = serde_json::Map::new();
    if let Some(p) = plate.filter(|p| *p != printer.plate_type) {
        changed.insert("plate_type".into(), json!([printer.plate_type, p]));
    }
    if let Some(n) = nozzle.as_deref().filter(|n| *n != printer.nozzle_diameter) {
        changed.insert("nozzle_diameter".into(), json!([printer.nozzle_diameter, n]));
    }
    let printer = if changed.is_empty() {
        printer
    } else {
        let updated = state
            .db
            .update_printer(&id, None, None, nozzle.as_deref(), None, None, None, None, None, plate, None)
            .ok_or_else(not_found)?;
        crate::audit::record(
            &state.db,
            &user,
            "printer.equipment",
            crate::audit::Target { kind: "printer", id: &updated.id, name: &updated.name },
            Value::Object(changed),
        );
        updated
    };
    Ok(Json(view(&state, &printer, &tree, &viewer)))
}

async fn delete_printer(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    auth::require(&user, Cap::PrintersManage)?;
    state.db.delete_access_rules_for("printer", &id);
    state.db.delete_label_links_for("printer", &id);
    if !state.db.delete_printer(&id) {
        return Err(not_found());
    }
    state.cameras.invalidate(&id);
    resync(&state);
    Ok(StatusCode::NO_CONTENT)
}

/// Live status of every connected printer (those with an address, serial
/// number and access code).
async fn list_status(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!(state.printer_statuses()))
}

/// Server-sent events: one `status` event per connected printer, then one
/// each time a printer reports.
async fn status_events(
    State(state): State<Arc<AppState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    // Subscribe before taking the snapshot so nothing falls in between.
    let updates = state.printers.subscribe();
    let snapshot = state.printer_statuses();
    let db = state.db.clone();
    let live = futures_util::stream::unfold(updates, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(status) => return Some((status, rx)),
                // A slow client skips intermediate reports; later ones carry
                // the full state anyway.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return None,
            }
        }
    })
    .map(move |mut status| {
        crate::specialty::apply_status(&db, &mut status);
        crate::inventory::apply_status(&db, &mut status);
        status
    });
    let stream = futures_util::stream::iter(snapshot).chain(live).map(|status| {
        Ok(Event::default()
            .event("status")
            .data(serde_json::to_string(&status).expect("statuses serialize")))
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

// -- Tray specialty overrides (src/specialty.rs) -----------------------------------

fn valid_slot(slot: i64) -> Result<(), ApiError> {
    if (0..=255).contains(&slot) {
        Ok(())
    } else {
        Err((StatusCode::BAD_REQUEST, Json(json!({"error": format!("slot must be 0 to 255 (got {slot})")}))))
    }
}

/// `GET /api/printers/{id}/trays/specialty`: saved per-slot specialty overrides.
async fn list_tray_specialties(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    state.db.get_printer(&id).ok_or_else(not_found)?;
    Ok(Json(json!(state.db.list_tray_specialties(&id))))
}

#[derive(Deserialize)]
struct SetTraySpecialty {
    /// `true` = mark specialty, `false` = override auto-detection to ordinary,
    /// `null` (or omitted) = revert to automatic detection.
    #[serde(default)]
    specialty: Option<bool>,
    /// Optional short reason (e.g. `"Sam's spool"`), kept when `specialty: true`.
    #[serde(default)]
    note: Option<String>,
}

/// `PUT /api/printers/{id}/trays/{slot}/specialty`: mark a slot specialty,
/// override auto-detection to ordinary, or clear the override (`specialty: null`).
async fn set_tray_specialty(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path((id, slot)): Path<(String, i64)>,
    Json(body): Json<SetTraySpecialty>,
) -> Result<Json<Value>, ApiError> {
    valid_slot(slot)?;
    let printer = state.db.get_printer(&id).ok_or_else(not_found)?;
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    if !crate::equipment::may_set(&state, &crate::equipment::editors(&state), &tree, &viewer, &printer) {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({"error": format!("you can't change spool settings on {}; ask its operators", printer.name)})),
        ));
    }
    // Current tray (if the printer reports it) to bind an ordinary override to
    // the loaded spool and return resolved status.
    let raw_status = state.printers.status(&id);
    let current_tray = raw_status
        .as_ref()
        .and_then(|s| s.loaded_trays().into_iter().find(|t| t.slot == slot).cloned());
    let spool_key = current_tray.as_ref().map(crate::specialty::spool_key).unwrap_or_default();

    match body.specialty {
        Some(true) => {
            let note = crate::specialty::clean_note(body.note.as_deref());
            state.db.set_tray_specialty(&id, slot, true, &note, &spool_key, Some(&user.username));
            crate::audit::record(
                &state.db,
                &user,
                "printer.tray_specialty",
                crate::audit::Target { kind: "printer", id: &printer.id, name: &printer.name },
                json!({"slot": slot, "specialty": true, "note": note}),
            );
        }
        Some(false) => {
            state.db.set_tray_specialty(&id, slot, false, "", &spool_key, Some(&user.username));
            crate::audit::record(
                &state.db,
                &user,
                "printer.tray_specialty",
                crate::audit::Target { kind: "printer", id: &printer.id, name: &printer.name },
                json!({"slot": slot, "specialty": false}),
            );
        }
        None => {
            if state.db.clear_tray_specialty(&id, slot) {
                crate::audit::record(
                    &state.db,
                    &user,
                    "printer.tray_specialty",
                    crate::audit::Target { kind: "printer", id: &printer.id, name: &printer.name },
                    json!({"slot": slot, "specialty": null}),
                );
            }
        }
    }
    state.printers.notify(&id);
    let saved = state.db.get_tray_specialty(&id, slot);
    let resolved = state
        .printer_status(&id)
        .and_then(|s| s.loaded_trays().into_iter().find(|t| t.slot == slot).cloned());
    Ok(Json(json!({
        "printer_id": id,
        "slot": slot,
        "specialty": resolved.as_ref().map(|t| t.specialty).unwrap_or_else(|| saved.as_ref().is_some_and(|r| r.specialty)),
        "specialty_source": resolved.as_ref().and_then(|t| t.specialty_source.clone()).or_else(|| saved.as_ref().map(|r| if r.specialty { "manual".into() } else { "override".into() })),
        "specialty_reason": resolved.as_ref().and_then(|t| t.specialty_reason.clone()).or_else(|| saved.as_ref().filter(|r| !r.note.is_empty()).map(|r| r.note.clone())),
        "override": saved,
    })))
}

/// `DELETE /api/printers/{id}/trays/{slot}/specialty`: revert a slot to automatic
/// specialty detection.
async fn delete_tray_specialty(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path((id, slot)): Path<(String, i64)>,
) -> Result<StatusCode, ApiError> {
    valid_slot(slot)?;
    let printer = state.db.get_printer(&id).ok_or_else(not_found)?;
    let (tree, viewer) = crate::groups_api::context(&state, &user);
    if !crate::equipment::may_set(&state, &crate::equipment::editors(&state), &tree, &viewer, &printer) {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({"error": format!("you can't change spool settings on {}; ask its operators", printer.name)})),
        ));
    }
    if state.db.clear_tray_specialty(&id, slot) {
        crate::audit::record(
            &state.db,
            &user,
            "printer.tray_specialty",
            crate::audit::Target { kind: "printer", id: &printer.id, name: &printer.name },
            json!({"slot": slot, "specialty": null}),
        );
    }
    state.printers.notify(&id);
    Ok(StatusCode::NO_CONTENT)
}

/// The merged raw MQTT report, for debugging (admins).
async fn raw_report(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    auth::require(&user, Cap::PrintersManage)?;
    state.db.get_printer(&id).ok_or_else(not_found)?;
    Ok(Json(state.printers.report(&id).unwrap_or(Value::Null)))
}

/// Where a printer's camera pictures come from, or why there are none.
async fn camera_kind(state: &AppState, p: &Printer) -> Result<CameraKind, String> {
    match protocol_of(p) {
        Some(Protocol::Bambu) => {
            if p.address.trim().is_empty() || p.access_code.trim().is_empty() {
                return Err("the printer has no address or access code set".into());
            }
            let model_id = state
                .profile_store
                .machine_model(&p.machine_profile)
                .and_then(|m| m.model_id.clone())
                .or_else(|| crate::printer::bambu_models::id_for(&p.machine_profile).map(String::from));
            Ok(crate::camera::bambu_kind(model_id.as_deref(), p.address.trim(), p.access_code.trim()))
        }
        Some(Protocol::Moonraker) => crate::moonraker::camera(p).await,
        Some(Protocol::OctoPrint) => crate::octoprint::camera(p).await,
        Some(Protocol::PrusaLink) => Err("PrusaLink has no camera".into()),
        Some(Protocol::Sdcp) => crate::sdcp::camera(state, p).await,
        None => Err("FarmSlicer can't show this printer's camera".into()),
    }
}

#[derive(Deserialize, Default)]
struct CameraQuery {
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    priority: Option<String>,
}

impl CameraQuery {
    fn viewer_mode(&self) -> ViewerMode {
        if self.mode.as_deref() == Some("preview") {
            let priority = match self.priority.as_deref() {
                Some("idle") => PreviewPriority::Idle,
                _ => PreviewPriority::Active,
            };
            ViewerMode::Preview(priority)
        } else {
            ViewerMode::Live
        }
    }
}

enum CameraTarget {
    Existing(Subscription),
    Start(CameraSource),
}

/// `GET /api/printers/{id}/camera` (WebSocket): the live camera, or an
/// adaptive low-fps preview (`?mode=preview&priority=active|idle`). First a
/// text message `{"type":"hello","kind":"h264"|"jpeg"}` (preview adds
/// `"mode":"preview"` and sends `{"type":"rate","fps":...}` updates); then,
/// for H.264, a text `{"type":"h264-init",codec,description(base64 avcC),width,height}`
/// and binary access units `[key u8][timestamp µs i64 LE][AVC data]` (preview
/// sends keyframes only); for JPEG, binary JPEG frames. `{"type":"error",message}`
/// ends the stream (also when the printer has no camera FarmSlicer can show).
async fn camera(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<CameraQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let p = state.db.get_printer(&id).ok_or_else(not_found)?;
    let mode = query.viewer_mode();
    let target = if let Some(sub) = state.cameras.subscribe_existing(&p.id, mode) {
        Ok(CameraTarget::Existing(sub))
    } else {
        camera_kind(&state, &p)
            .await
            .map(|kind| CameraTarget::Start(CameraSource { printer_id: p.id, name: p.name, kind }))
    };
    Ok(ws
        .on_upgrade(move |mut socket| async move {
            match target {
                Ok(target) => {
                    let sub = match target {
                        CameraTarget::Existing(sub) => sub,
                        CameraTarget::Start(source) => state.cameras.watch(source, mode),
                    };
                    serve_camera(sub, mode, socket).await;
                }
                Err(message) => {
                    let _ = socket.send(text(json!({"type": "error", "message": message}))).await;
                    let _ = socket.send(Message::Close(None)).await;
                }
            }
        })
        .into_response())
}

/// `GET /api/printers/{id}/snapshot`: a still picture (JPEG, the camera's
/// full size) taken now, `X-Taken-At` its time. 404 when the printer has no
/// camera, 502 with the reason when there's no usable new picture.
async fn snapshot(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Response, ApiError> {
    let p = state.db.get_printer(&id).ok_or_else(not_found)?;
    let has_camera = protocol_of(&p).is_some_and(|proto| proto.capabilities().camera);
    let failed = |message: String| {
        let code = if has_camera { StatusCode::BAD_GATEWAY } else { StatusCode::NOT_FOUND };
        (code, Json(json!({"error": message})))
    };
    // A live viewer: polled cameras are read at their full rate meanwhile.
    let sub = match state.cameras.subscribe_existing(&p.id, ViewerMode::Live) {
        Some(sub) => sub,
        None => {
            let kind = camera_kind(&state, &p).await.map_err(failed)?;
            state.cameras.watch(CameraSource { printer_id: p.id, name: p.name, kind }, ViewerMode::Live)
        }
    };
    let still = crate::camera::still::take(sub).await.map_err(failed)?;
    let headers = [
        (header::CONTENT_TYPE, "image/jpeg".to_string()),
        (header::CACHE_CONTROL, "no-store".to_string()),
        (TAKEN_AT, still.taken_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
    ];
    Ok((headers, still.jpeg).into_response())
}

fn text(v: Value) -> Message {
    Message::Text(v.to_string().into())
}

/// One frame as a message; None = drop it.
fn encode(frame: &Frame) -> Message {
    match frame {
        Frame::H264Init { codec, description, width, height } => text(json!({
            "type": "h264-init",
            "codec": codec,
            "description": base64::engine::general_purpose::STANDARD.encode(description),
            "width": width,
            "height": height,
        })),
        Frame::H264 { key, timestamp_us, data } => {
            let mut buf = Vec::with_capacity(9 + data.len());
            buf.push(u8::from(*key));
            buf.extend_from_slice(&timestamp_us.to_le_bytes());
            buf.extend_from_slice(data);
            Message::Binary(buf.into())
        }
        Frame::Jpeg(data) => Message::Binary(data.clone()),
        Frame::Error(message) => text(json!({"type": "error", "message": message})),
    }
}

async fn serve_camera(mut sub: Subscription, mode: ViewerMode, mut socket: WebSocket) {
    match mode {
        ViewerMode::Live => serve_camera_live(&mut sub, &mut socket).await,
        ViewerMode::Preview(_) => serve_camera_preview(&mut sub, &mut socket).await,
    }
    let _ = socket.send(Message::Close(None)).await;
}

async fn serve_camera_live(sub: &mut Subscription, socket: &mut WebSocket) {
    if socket.send(text(json!({"type": "hello", "kind": sub.browser_kind}))).await.is_err() {
        return;
    }
    for frame in &sub.backlog {
        if socket.send(encode(frame)).await.is_err() {
            return;
        }
    }
    // After falling behind, H.264 deltas are useless until the next key frame.
    let mut need_key = false;
    loop {
        tokio::select! {
            frame = sub.frames.recv() => match frame {
                Ok(frame) => {
                    match &*frame {
                        Frame::H264 { key: false, .. } if need_key => continue,
                        Frame::H264 { key: true, .. } => need_key = false,
                        _ => {}
                    }
                    let last = matches!(*frame, Frame::Error(_));
                    if socket.send(encode(&frame)).await.is_err() || last {
                        break;
                    }
                }
                Err(RecvError::Lagged(_)) => need_key = true,
                Err(RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                Some(Ok(_)) => {}
            },
        }
    }
}

#[derive(Deserialize)]
struct PreviewClientMsg {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    priority: Option<String>,
}

async fn serve_camera_preview(sub: &mut Subscription, socket: &mut WebSocket) {
    if socket
        .send(text(json!({"type": "hello", "kind": sub.browser_kind, "mode": "preview"})))
        .await
        .is_err()
    {
        return;
    }
    let mut send_ema_ms = 0.0_f64;
    let mut reported_fps = sub.preview_fps(send_ema_ms);
    if socket.send(text(json!({"type": "rate", "fps": reported_fps}))).await.is_err() {
        return;
    }

    // Send only stream setup + the latest key frame (or latest JPEG) from the
    // backlog so the card gets an instant snapshot without decoding deltas.
    let mut last_sent: Option<Instant> = None;
    let mut latest_visual: Option<Arc<Frame>> = None;
    for frame in &sub.backlog {
        match &**frame {
            Frame::H264Init { .. } => {
                if socket.send(encode(frame)).await.is_err() {
                    return;
                }
            }
            Frame::H264 { key: true, .. } | Frame::Jpeg(_) => {
                latest_visual = Some(frame.clone());
            }
            _ => {}
        }
    }
    if let Some(frame) = latest_visual {
        let t0 = Instant::now();
        if socket.send(encode(&frame)).await.is_err() {
            return;
        }
        send_ema_ms = t0.elapsed().as_secs_f64() * 1000.0;
        last_sent = Some(Instant::now());
    }

    let mut rate_tick = tokio::time::interval(Duration::from_secs(3));
    rate_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            frame = sub.frames.recv() => match frame {
                Ok(frame) => match &*frame {
                    Frame::H264Init { .. } => {
                        if socket.send(encode(&frame)).await.is_err() {
                            break;
                        }
                    }
                    Frame::H264 { key: false, .. } => continue,
                    Frame::H264 { key: true, .. } | Frame::Jpeg(_) => {
                        let interval = sub.preview_interval(send_ema_ms);
                        if last_sent.is_some_and(|t| t.elapsed() < interval) {
                            continue;
                        }
                        let t0 = Instant::now();
                        if socket.send(encode(&frame)).await.is_err() {
                            break;
                        }
                        let sample_ms = t0.elapsed().as_secs_f64() * 1000.0;
                        send_ema_ms = if send_ema_ms == 0.0 {
                            sample_ms
                        } else {
                            send_ema_ms * 0.7 + sample_ms * 0.3
                        };
                        last_sent = Some(Instant::now());
                        let next_fps = sub.preview_fps(send_ema_ms);
                        if (next_fps - reported_fps).abs() >= 0.05 {
                            reported_fps = next_fps;
                            if socket.send(text(json!({"type": "rate", "fps": reported_fps}))).await.is_err() {
                                break;
                            }
                        }
                    }
                    Frame::Error(_) => {
                        let _ = socket.send(encode(&frame)).await;
                        break;
                    }
                },
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            },
            _ = rate_tick.tick() => {
                let next_fps = sub.preview_fps(send_ema_ms);
                if (next_fps - reported_fps).abs() >= 0.05 {
                    reported_fps = next_fps;
                    if socket.send(text(json!({"type": "rate", "fps": reported_fps}))).await.is_err() {
                        break;
                    }
                }
            }
            incoming = socket.recv() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                Some(Ok(Message::Text(raw))) => {
                    if let Ok(msg) = serde_json::from_str::<PreviewClientMsg>(raw.as_str()) {
                        if msg.kind == "priority" {
                            let prio = match msg.priority.as_deref() {
                                Some("idle") => PreviewPriority::Idle,
                                _ => PreviewPriority::Active,
                            };
                            sub.set_priority(prio);
                            let next_fps = sub.preview_fps(send_ema_ms);
                            if (next_fps - reported_fps).abs() >= 0.05 {
                                reported_fps = next_fps;
                                if socket.send(text(json!({"type": "rate", "fps": reported_fps}))).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
                Some(Ok(_)) => {}
            },
        }
    }
}

/// `GET /api/printer-protocols`: the protocols FarmSlicer speaks and what
/// each can do.
async fn list_protocols() -> Json<Value> {
    Json(json!(Protocol::ALL
        .iter()
        .map(|p| json!({"id": p.as_str(), "label": p.label(), "capabilities": p.capabilities(), "connection": p.connection()}))
        .collect::<Vec<_>>()))
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/printer-protocols", get(list_protocols))
        .route("/api/printers", get(list_printers).post(create_printer))
        .route("/api/printers/status", get(list_status))
        .route("/api/printers/events", get(status_events))
        .route("/api/printers/{id}", axum::routing::patch(update_printer).delete(delete_printer))
        .route("/api/printers/{id}/equipment", axum::routing::post(set_equipment))
        .route("/api/printers/{id}/trays/specialty", get(list_tray_specialties))
        .route(
            "/api/printers/{id}/trays/{slot}/specialty",
            axum::routing::put(set_tray_specialty).delete(delete_tray_specialty),
        )
        .route("/api/printers/{id}/report", get(raw_report))
        .route("/api/printers/{id}/camera", get(camera))
        .route("/api/printers/{id}/snapshot", get(snapshot))
}
