use axum::{
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, StatusCode},
    middleware,
    response::IntoResponse,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::permissions::{Cap, GroupCap};
use crate::auth::{self, CurrentUser};
use crate::auth_api;
use crate::config_policy;
use crate::db::{Db, Job, JobFilter, User};
use crate::discovery;
use crate::groups::{Tree, Viewer};
use crate::groups_api;
use crate::join_api;
use crate::nozzles;
use crate::overlay;
use crate::placement::{JobPlates, Placement};
use crate::printer::PrinterHub;
use crate::printers_api;
use crate::prints_api;
use crate::profiles::ProfileStore;
use crate::progress;
use crate::quota;
use crate::slicer;

struct SlicerHandle(slicer::SlicerBox);
// Safety: Slicer is only accessed through Mutex, one thread at a time
unsafe impl Send for SlicerHandle {}
unsafe impl Sync for SlicerHandle {}

pub struct AppState {
    pub db: Arc<Db>,
    pub data_dir: std::path::PathBuf,
    slicer: Mutex<SlicerHandle>,
    pub profile_store: ProfileStore,
    pub discovered: Arc<discovery::DiscoveryMap>,
    /// Live links to the farm's printers (src/printer/).
    pub printers: PrinterHub,
    /// Camera feeds, started while someone watches.
    pub cameras: crate::camera::CameraHub,
    /// Pictures of prints started outside FarmSlicer, fetched from printers.
    pub printer_thumbs: crate::printer_thumbs::PrinterThumbs,
    /// Videos of prints found on printers, and who is watching.
    pub videos: crate::videos::Videos,
    /// WebAuthn relying party + in-flight ceremonies (src/auth.rs).
    pub rp: auth::Rp,
}

impl AppState {
    /// A printer's live status with manual specialty overrides applied, and
    /// the spools the inventory knows are in it.
    pub fn printer_status(&self, printer_id: &str) -> Option<crate::printer::PrinterStatus> {
        let mut s = self.printers.status(printer_id)?;
        crate::specialty::apply_status(&self.db, &mut s);
        crate::inventory::apply_status(&self.db, &mut s);
        Some(s)
    }

    /// Every connected printer's live status, as [`Self::printer_status`].
    pub fn printer_statuses(&self) -> Vec<crate::printer::PrinterStatus> {
        self.printers
            .statuses()
            .into_iter()
            .map(|mut s| {
                crate::specialty::apply_status(&self.db, &mut s);
                crate::inventory::apply_status(&self.db, &mut s);
                s
            })
            .collect()
    }

    /// Pack `models`' copies onto plates with libslic3r's arrange (waits for
    /// the slicer: one engine call at a time).
    pub fn arrange(&self, models: &Vec<slicer::ModelInput>, config_json: &str, spacing_mm: f64) -> slicer::ArrangeResult {
        let handle = self.slicer.lock().unwrap();
        handle.0.arrange(models, config_json, spacing_mm)
    }

    pub fn new(
        db: Arc<Db>,
        data_dir: std::path::PathBuf,
        slicer: slicer::SlicerBox,
        profile_store: ProfileStore,
        discovered: Arc<discovery::DiscoveryMap>,
        printers: PrinterHub,
        rp: auth::Rp,
    ) -> Self {
        Self {
            db,
            data_dir,
            slicer: Mutex::new(SlicerHandle(slicer)),
            profile_store,
            discovered,
            printers,
            cameras: Default::default(),
            printer_thumbs: Default::default(),
            videos: Default::default(),
            rp,
        }
    }
}

// -- Health --

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

/// Load information the Slice page uses to suggest where to compute.
async fn server_status(State(state): State<Arc<AppState>>) -> Json<Value> {
    let jobs = state.db.list_jobs();
    let server_active = jobs
        .iter()
        .filter(|j| j.source == "server" && matches!(j.status.as_str(), "queued" | "slicing"))
        .count();
    let browser_engine = std::path::Path::new("dist/web/wasm/manifest.json").exists();
    Json(json!({
        "server_active_jobs": server_active,
        "slicer_busy": server_active > 0,
        "cpus": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
        "browser_engine_available": browser_engine,
    }))
}

// -- Profiles --

async fn list_machine_models(State(state): State<Arc<AppState>>) -> Json<Value> {
    let models: Vec<_> = state
        .profile_store
        .machine_models()
        .iter()
        .map(|m| {
            json!({
                "name": m.name,
                "vendor": m.vendor,
                "vendor_display": m.vendor_display,
                "nozzle_diameters": m.nozzle_diameters,
                "variants": m.variants,
                "model_id": m.model_id,
                "nozzles": m.nozzles,
            })
        })
        .collect();
    Json(json!(models))
}

async fn list_machines(State(state): State<Arc<AppState>>) -> Json<Value> {
    let machines: Vec<_> = state
        .profile_store
        .instantiable_machines()
        .into_iter()
        .map(|m| json!({"name": m.name, "vendor": m.vendor}))
        .collect();
    Json(json!(machines))
}

#[derive(Deserialize)]
struct ProfileQuery {
    machine: Option<String>,
}

#[derive(Deserialize)]
struct ResolveQuery {
    machine: String,
    process: String,
    filament: String,
}

async fn resolve_profiles(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ResolveQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let config_str = state
        .profile_store
        .resolve_config(&q.machine, &q.process, &[q.filament.as_str()])
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": format!("Profile error: {e}")})),
            )
        })?;
    let config: Value = serde_json::from_str(&config_str).unwrap_or(json!({}));
    Ok(Json(config))
}

#[derive(Deserialize)]
struct ResolveSingleQuery {
    name: String,
}

async fn resolve_single_profile(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ResolveSingleQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let config_str = state
        .profile_store
        .resolve_single(&q.name)
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": format!("Profile error: {e}")})),
            )
        })?;
    let config: Value = serde_json::from_str(&config_str).unwrap_or(json!({}));
    Ok(Json(config))
}

/// 400 for a `machine` that is no preset: an empty list would look like a
/// printer nothing fits.
fn known_machine(state: &AppState, q: &ProfileQuery) -> Result<(), ApiError> {
    match q.machine.as_deref().and_then(|m| state.profile_store.unknown_machine(m)) {
        Some(why) => Err(api_err(StatusCode::BAD_REQUEST, why)),
        None => Ok(()),
    }
}

async fn list_processes(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>, ApiError> {
    known_machine(&state, &q)?;
    let processes: Vec<_> = match &q.machine {
        Some(machine) => state
            .profile_store
            .processes_for_machine(machine)
            .into_iter()
            .map(|p| {
                json!({"name": p.name, "vendor": p.vendor, "description": p.description})
            })
            .collect(),
        None => state
            .profile_store
            .processes()
            .iter()
            .filter(|p| p.instantiable)
            .map(|p| {
                json!({"name": p.name, "vendor": p.vendor, "description": p.description})
            })
            .collect(),
    };
    Ok(Json(json!(processes)))
}

async fn list_filaments(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>, ApiError> {
    known_machine(&state, &q)?;
    let prices = crate::cost::Prices::load(&state.db);
    let filaments: Vec<_> = match &q.machine {
        // With what each filament is and costs: the Slice page picks
        // support materials with it.
        Some(machine) => state
            .profile_store
            .filaments_for_machine(machine)
            .into_iter()
            .map(|f| {
                let mut v = json!({"name": f.name, "vendor": f.vendor});
                if let Some(info) = state.profile_store.filament_info(&f.name) {
                    v["price_per_kg"] = json!(prices.per_kg(&info.tray_material));
                    v["material"] = json!(info.material);
                    v["support"] = json!(info.support);
                    v["soluble"] = json!(info.soluble);
                    v["tray_material"] = json!(info.tray_material);
                    v["specialty"] = json!(info.specialty);
                    // Matches a loaded spool's `filament_id` (the Slice page's
                    // loaded filaments).
                    if !info.filament_id.is_empty() {
                        v["filament_id"] = json!(info.filament_id);
                    }
                }
                v
            })
            .collect(),
        None => state
            .profile_store
            .filaments()
            .iter()
            .filter(|f| f.instantiable)
            .map(|f| json!({"name": f.name, "vendor": f.vendor}))
            .collect(),
    };
    Ok(Json(json!(filaments)))
}

// -- Discovery --

async fn list_discovered(State(state): State<Arc<AppState>>) -> Json<Value> {
    let map = state.discovered.lock().unwrap();
    let printers: Vec<_> = map
        .values()
        .map(|p| {
            json!(p)
        })
        .collect();
    Json(json!(printers))
}

// -- Custom Profiles --

async fn list_custom_profiles(State(state): State<Arc<AppState>>) -> Json<Value> {
    let profiles = state.db.list_custom_profiles();
    Json(json!(profiles))
}

#[derive(Deserialize)]
struct CreateCustomProfile {
    name: String,
    profile_type: String,
    base_profile: String,
    overrides: Option<String>,
}

async fn create_custom_profile(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Json(body): Json<CreateCustomProfile>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    auth::require_full(&user)?;
    if body.name.trim().is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Name is required"})),
        ));
    }
    if !["process", "filament"].contains(&body.profile_type.as_str()) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "profile_type must be 'process' or 'filament'"})),
        ));
    }
    let overrides = body.overrides.as_deref().unwrap_or("{}");
    config_policy::parse(overrides)
        .and_then(|m| config_policy::check(&m, auth::can(&user, Cap::GcodeCustom)))
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
    let profile = state.db.create_custom_profile(
        &body.name,
        &body.profile_type,
        &body.base_profile,
        overrides,
    );
    Ok((StatusCode::CREATED, Json(json!(profile))))
}

#[derive(Deserialize)]
struct UpdateCustomProfile {
    name: Option<String>,
    overrides: Option<String>,
}

async fn update_custom_profile(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<UpdateCustomProfile>,
) -> Result<StatusCode, ApiError> {
    auth::require_full(&user)?;
    let Some(existing) = state.db.get_custom_profile(&id) else {
        return Err(api_err(StatusCode::NOT_FOUND, "no such profile"));
    };
    let name = body.name.as_deref().unwrap_or(&existing.name);
    let overrides = body.overrides.as_deref().unwrap_or(&existing.overrides);
    if body.overrides.is_some() {
        config_policy::parse(overrides)
            .and_then(|m| config_policy::check(&m, auth::can(&user, Cap::GcodeCustom)))
            .map_err(|e| api_err(StatusCode::BAD_REQUEST, e))?;
    }
    if state.db.update_custom_profile(&id, name, overrides) {
        Ok(StatusCode::OK)
    } else {
        Err(api_err(StatusCode::NOT_FOUND, "no such profile"))
    }
}

async fn delete_custom_profile(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> StatusCode {
    if auth::require_full(&user).is_err() {
        return StatusCode::FORBIDDEN;
    }
    if state.db.delete_custom_profile(&id) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

async fn get_custom_profile(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    let Some(profile) = state.db.get_custom_profile(&id) else {
        return Err(StatusCode::NOT_FOUND);
    };

    // Resolve the base profile and overlay custom overrides
    let resolved = if let Ok(base_config_str) = state.profile_store.resolve_single(&profile.base_profile) {
        if let Ok(mut config) = serde_json::from_str::<serde_json::Map<String, Value>>(&base_config_str) {
            if let Ok(overrides) = serde_json::from_str::<serde_json::Map<String, Value>>(&profile.overrides) {
                for (k, v) in overrides {
                    config.insert(k, v);
                }
            }
            Some(Value::Object(config))
        } else {
            None
        }
    } else {
        None
    };

    Ok(Json(json!({
        "id": profile.id,
        "name": profile.name,
        "profile_type": profile.profile_type,
        "base_profile": profile.base_profile,
        "overrides": serde_json::from_str::<Value>(&profile.overrides).unwrap_or(json!({})),
        "resolved_config": resolved,
        "created_at": profile.created_at,
        "updated_at": profile.updated_at,
    })))
}

// -- Jobs --

type ApiError = (StatusCode, Json<Value>);

fn api_err(code: StatusCode, msg: impl Into<String>) -> ApiError {
    (code, Json(json!({"error": msg.into()})))
}

/// Does the job have a model file on the server?
pub fn model_available(job: &Job) -> bool {
    !job.model_path.is_empty() && std::path::Path::new(&job.model_path).exists()
}

#[derive(Deserialize, Default)]
struct JobQuery {
    /// Only jobs charged to this group or its subgroups.
    #[serde(default)]
    group: Option<String>,
    /// Only the caller's own jobs.
    #[serde(default, deserialize_with = "crate::query::flag")]
    mine: Option<bool>,
}

/// What the caller may see, narrowed by the query.
fn job_filter(tree: &Tree, viewer: &Viewer, q: &JobQuery) -> JobFilter {
    JobFilter {
        visible_to: viewer
            .visible_groups(tree)
            .map(|groups| (viewer.user.id.clone(), groups)),
        user_id: q.mine.unwrap_or(false).then(|| viewer.user.id.clone()),
        group_ids: q.group.as_deref().map(|g| tree.subtree(g)),
        shared_ids: viewer.shared_job_ids(),
    }
}

async fn list_jobs(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Query(q): Query<JobQuery>,
) -> Json<Value> {
    let (tree, viewer) = groups_api::context(&state, &user);
    let prices = crate::cost::Prices::load(&state.db);
    let jobs: Vec<Value> = state
        .db
        .list_jobs_filtered(&job_filter(&tree, &viewer, &q))
        .into_iter()
        .map(|job| {
            let mut v = json!(job);
            v["estimated_cost"] = json!(prices.job(&job));
            v
        })
        .collect();
    Json(json!(jobs))
}

/// `GET /api/prices`: currency and price per kg (for showing estimates).
async fn get_prices(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!(crate::cost::Prices::load(&state.db)))
}

/// A job the caller may see, or 404.
fn visible_job(state: &AppState, user: &User, id: &str) -> Result<(Job, Tree, Viewer), ApiError> {
    let (tree, viewer) = groups_api::context(state, user);
    match state.db.get_job(id) {
        Some(job) if viewer.can_see_job(&tree, &job) => Ok((job, tree, viewer)),
        _ => Err(api_err(StatusCode::NOT_FOUND, "job not found")),
    }
}

/// Browser jobs are driven by the tab that created them.
fn own_job(state: &AppState, user: &User, id: &str) -> Result<Job, StatusCode> {
    match state.db.get_job(id) {
        Some(job) if job.user_id.as_deref() == Some(user.id.as_str()) || auth::auth_disabled() => Ok(job),
        _ => Err(StatusCode::NOT_FOUND),
    }
}

#[derive(Deserialize)]
struct UpdateJob {
    /// The group to charge the job to; null = personal.
    group_id: Option<String>,
}

/// Move a job to another group (or make it personal): its creator, into a
/// group they're an active member of; admins anywhere.
async fn update_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<UpdateJob>,
) -> Result<Json<Value>, ApiError> {
    let (job, tree, viewer) = visible_job(&state, &user, &id)?;
    if !viewer.owns_job(&tree, &job) {
        return Err(api_err(StatusCode::FORBIDDEN, "only the job's creator or those who edit its library can move it"));
    }
    if let Some(g) = &body.group_id {
        if tree.get(g).is_none() {
            return Err(api_err(StatusCode::BAD_REQUEST, "no such group"));
        }
        if !viewer.can(Cap::GroupsManageAll) && !viewer.can_charge(g) {
            return Err(api_err(StatusCode::FORBIDDEN, "you are not an active member of that group"));
        }
    }
    if body.group_id != job.group_id {
        // Another library: out of its folder.
        state.db.file_item("job", &id, None, &user.id);
    }
    state.db.set_job_group(&id, body.group_id.as_deref());
    Ok(Json(json!(state.db.get_job(&id))))
}

/// `GET /api/jobs/{id}`: one job, with its models, inputs and plate.
async fn get_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (job, tree, viewer) = visible_job(&state, &user, &id)?;
    // The same parts sliced for other printers (re-targets of one job).
    let also: Vec<Value> = state
        .db
        .job_family(job.retargeted_from.as_deref().unwrap_or(&job.id))
        .into_iter()
        .filter(|j| j.id != job.id && viewer.can_see_job(&tree, j))
        .map(|j| {
            let machine = job_inputs(&j).map(|i| i.machine).unwrap_or_default();
            json!({ "id": j.id, "status": j.status, "printer_name": j.printer_name, "machine": machine, "created_at": j.created_at })
        })
        .collect();
    let models: Vec<Value> = state
        .db
        .job_models(&id)
        .iter()
        .map(|m| {
            let mut v = json!(m);
            v["stored"] = json!(m.stored());
            v
        })
        .collect();
    let mut v = json!(job);
    v["estimated_cost"] = json!(crate::cost::Prices::load(&state.db).job(&job));
    v["models"] = json!(models);
    v["inputs"] = job_inputs(&job).map_or(Value::Null, |i| json!(i));
    // Every plate; `plate` (the only one) for pages from before several.
    let plates = job_plates(&job);
    v["plate"] = if plates.several() { Value::Null } else { json!(plates.plates[0]) };
    v["plates"] = json!(plates.plates);
    v["nozzle_plan"] = job.nozzle_plan_json.as_deref().and_then(|p| serde_json::from_str(p).ok()).unwrap_or(Value::Null);
    v["also_sliced_for"] = json!(also);
    Ok(Json(v))
}

/// A job's real filament colours, in filament order, `None` where nobody
/// chose one: its package names a colour then too, but a placeholder. `None`
/// for uploads: their files' colours are their own. (The web app's twin:
/// `jobColors`, web/src/jobConfig.ts.)
pub(crate) fn known_colours(job: &Job) -> Option<Vec<Option<String>>> {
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
pub(crate) fn job_inputs(job: &Job) -> Option<JobInputs> {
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

/// A file name safe inside a Content-Disposition header.
fn attachment_name(name: &str) -> String {
    name.chars().filter(|c| !matches!(c, '"' | '\\' | '\r' | '\n')).collect()
}

/// Send one stored model file.
fn model_response(path: &str, name: &str) -> Result<axum::response::Response, ApiError> {
    let data = std::fs::read(path).map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{}\"", attachment_name(name))),
        ],
        data,
    )
        .into_response())
}

/// `GET /api/jobs/{id}/model`: the job's (first) source model.
async fn download_model(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> Result<axum::response::Response, ApiError> {
    let (job, tree, viewer) = visible_job(&state, &user, &id)?;
    if !viewer.can_use_job(&tree, &job) {
        return Err(api_err(StatusCode::FORBIDDEN, "this job is shared with you to look at, not to download"));
    }
    match state.db.job_models(&id).into_iter().find(|m| m.stored()) {
        Some(m) => model_response(&m.path, &m.name),
        None if model_available(&job) => model_response(&job.model_path, &job.model_name),
        None => Err(api_err(StatusCode::NOT_FOUND, "the model of this job is not on the server")),
    }
}

/// `GET /api/jobs/{id}/models/{idx}`: one of the job's source models.
async fn download_job_model(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path((id, idx)): Path<(String, i64)>,
) -> Result<axum::response::Response, ApiError> {
    let (job, tree, viewer) = visible_job(&state, &user, &id)?;
    if !viewer.can_use_job(&tree, &job) {
        return Err(api_err(StatusCode::FORBIDDEN, "this job is shared with you to look at, not to download"));
    }
    match state.db.job_models(&id).into_iter().find(|m| m.idx == idx) {
        Some(m) if m.stored() => model_response(&m.path, &m.name),
        Some(_) => Err(api_err(StatusCode::NOT_FOUND, "this model stayed in the browser that sliced it")),
        None => Err(api_err(StatusCode::NOT_FOUND, "no such model")),
    }
}

/// Delete a job the caller may delete (its creator, whoever manages its
/// group, admins), with its files. Refused while it's slicing (cancel
/// first) or while a print still needs its package.
fn delete_one_job(state: &AppState, user: &User, id: &str) -> Result<(), ApiError> {
    let (job, tree, viewer) = visible_job(state, user, id)?;
    if !viewer.owns_job(&tree, &job) && !auth::auth_disabled() {
        return Err(api_err(StatusCode::FORBIDDEN, "only the job's creator or those who edit its library can delete it"));
    }
    if matches!(job.status.as_str(), "queued" | "slicing") {
        return Err(api_err(StatusCode::CONFLICT, "the job is still slicing: cancel it first"));
    }
    if state.db.job_prints_in_progress(id) > 0 {
        return Err(api_err(StatusCode::CONFLICT, "a print of this job is waiting or in progress"));
    }
    let files = state.db.delete_job(id).ok_or_else(|| api_err(StatusCode::NOT_FOUND, "job not found"))?;
    state.db.delete_label_links_for("job", id);
    state.db.file_item("job", id, None, "");
    state.db.delete_shares_of("job", id);
    for f in files {
        // Only ever files the server made, under its data directory.
        let path = std::path::Path::new(&f);
        if path.starts_with(&state.data_dir) {
            std::fs::remove_file(path).ok();
        } else {
            eprintln!("job {id}: not deleting {f}: outside the data directory");
        }
    }
    println!("job {id}: deleted by {}", user.username);
    Ok(())
}

/// `DELETE /api/jobs/{id}`.
async fn delete_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    delete_one_job(&state, &user, &id).map(|()| StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct DeleteJobs {
    ids: Vec<String>,
}

/// `POST /api/jobs/delete` `{"ids": [...]}`: delete several jobs; each one
/// is checked like a single delete. Answers which went and why the others
/// didn't.
async fn delete_jobs(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Json(body): Json<DeleteJobs>,
) -> Result<Json<Value>, ApiError> {
    if body.ids.len() > 1000 {
        return Err(api_err(StatusCode::BAD_REQUEST, "at most 1000 jobs at a time"));
    }
    let mut deleted = Vec::new();
    let mut refused = Vec::new();
    for id in body.ids {
        match delete_one_job(&state, &user, &id) {
            Ok(()) => deleted.push(id),
            Err((_, Json(e))) => refused.push(json!({"id": id, "error": e["error"]})),
        }
    }
    Ok(Json(json!({"deleted": deleted, "refused": refused})))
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
fn parse_height_changes(text: &str, filaments: usize) -> Result<Vec<HeightChange>, String> {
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
fn check_height_change_plates(changes: &[HeightChange], plates: usize) -> Result<(), String> {
    match changes.iter().find(|c| c.plate.is_some_and(|p| p as usize > plates)) {
        Some(c) => Err(format!(
            "height_changes: the change at {} mm is for plate {}, but the job has {plates}",
            c.z,
            c.plate.unwrap_or(0)
        )),
        None => Ok(()),
    }
}

/// The most filaments a job may use (a plate's parts and supports; AMS
/// setups go up to 4 units x 4 trays plus external spools).
const MAX_FILAMENTS: usize = 32;

/// The most a `proposed` blob (the page's defaults, for the
/// defaults-changed report) may weigh.
const MAX_PROPOSED_BYTES: usize = 64 * 1024;

/// A model the browser kept ("keep on this device"): the server only knows
/// its name, size and digest.
#[derive(Deserialize)]
struct LocalModel {
    name: String,
    #[serde(default)]
    bytes: i64,
    #[serde(default)]
    sha256: Option<String>,
}

/// One of a new job's models.
struct NewModel {
    name: String,
    /// '' = kept in the browser.
    path: String,
    bytes: i64,
    sha256: Option<String>,
}

/// Files a request wrote; removed again unless the request succeeds.
#[derive(Default)]
struct Uploaded {
    paths: Vec<std::path::PathBuf>,
    keep: bool,
}

impl Drop for Uploaded {
    fn drop(&mut self) {
        if !self.keep {
            for p in &self.paths {
                std::fs::remove_file(p).ok();
            }
        }
    }
}

/// A job's display name: its model, or the first of several.
fn job_name(models: &[NewModel]) -> String {
    match models {
        [] => String::new(),
        [one] => one.name.clone(),
        [first, rest @ ..] => format!("{} + {} more", first.name, rest.len()),
    }
}

/// A model file's extension as stored (lowercase; STL when it has none).
fn model_extension(file_name: &str) -> String {
    std::path::Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_else(|| "stl".into())
}

/// `POST /api/jobs` (multipart):
/// - `model` (repeatable): the source models, in order. Every job keeps them
///   so it can be sliced again.
/// - `local_models`: browser jobs whose models stay in the browser, JSON
///   `[{"name", "bytes", "sha256"}]` (`model_name`: one, from older pages).
/// - `machine`, `process`, `filament` (repeatable: filament 1, 2, ...; the
///   overrides' `support_filament` / `support_interface_filament` pick
///   among them), `overrides`, `bed_type`, `color`,
///   `printer_id`, `routing`, `group_id`, `source` ("server" | "browser").
/// - `plates`: the parts on each plate (src/placement.rs `JobPlates`;
///   `plate`, one plate, from older pages); `placement`: one model's
///   placement, from older pages still.
/// - `proposed`: what the page proposed before the user changed anything
///   (JSON object; kept for the defaults-changed report).
/// - `retargeted_from`: the job these parts were sliced from before, for
///   another printer (one the caller can see); stored as its family's first.
async fn create_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Extension(auth::KeyScope(scope)): Extension<auth::KeyScope>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let models_dir = state.data_dir.join("models");
    std::fs::create_dir_all(&models_dir).ok();
    let bad = |e: &dyn std::fmt::Display| api_err(StatusCode::BAD_REQUEST, e.to_string());

    let mut uploaded = Uploaded::default();
    let mut models: Vec<NewModel> = Vec::new();
    let mut local_models: Vec<NewModel> = Vec::new();
    let mut inputs = JobInputs {
        routing: "auto".into(),
        source: "server".into(),
        ..Default::default()
    };
    let mut overrides_str = String::new();
    let mut placement_str = String::new();
    let mut plate_str = String::new();
    let mut proposed_str = String::new();
    let mut height_str = String::new();
    let mut project_str = String::new();
    let mut retargeted_str = String::new();

    while let Some(field) = multipart.next_field().await.map_err(|e| bad(&e))? {
        let name = field.name().unwrap_or("").to_string();
        if name == "model" {
            let file_name = field.file_name().unwrap_or("model.stl").to_string();
            let data = field.bytes().await.map_err(|e| bad(&e))?;
            let dest = models_dir.join(format!("{}.{}", uuid::Uuid::new_v4(), model_extension(&file_name)));
            std::fs::write(&dest, &data).map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            uploaded.paths.push(dest.clone());
            models.push(NewModel {
                name: file_name,
                path: dest.to_string_lossy().to_string(),
                bytes: data.len() as i64,
                sha256: Some(hex::encode(Sha256::digest(&data))),
            });
            continue;
        }
        let text = field.text().await.unwrap_or_default();
        match name.as_str() {
            "group_id" if !text.is_empty() => inputs.group_id = Some(text),
            "printer_id" if !text.is_empty() => inputs.printer_id = Some(text),
            "routing" => inputs.routing = text,
            "machine" => inputs.machine = text,
            "process" => inputs.process = text,
            "filament" if !text.is_empty() => inputs.filaments.push(text),
            "color" => inputs.color = text.trim().to_string(),
            "height_changes" => height_str = text,
            "colours" => {
                inputs.colours = serde_json::from_str(&text).map_err(|e| bad(&format!("colours: {e}")))?;
            }
            "overrides" => overrides_str = text,
            "bed_type" => inputs.bed_type = text.trim().to_string(),
            "placement" => placement_str = text.trim().to_string(),
            "plate" | "plates" => plate_str = text.trim().to_string(),
            "proposed" => proposed_str = text.trim().to_string(),
            "project" => project_str = text.trim().to_string(),
            "retargeted_from" => retargeted_str = text.trim().to_string(),
            "source" => inputs.source = text,
            "local_models" => {
                let list: Vec<LocalModel> =
                    serde_json::from_str(&text).map_err(|e| bad(&format!("local_models: {e}")))?;
                local_models.extend(list.into_iter().map(|m| NewModel {
                    name: m.name,
                    path: String::new(),
                    bytes: m.bytes.max(0),
                    sha256: m.sha256.filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())),
                }));
            }
            // Browser jobs from older pages send the file name only.
            "model_name" if !text.is_empty() => local_models.push(NewModel {
                name: text,
                path: String::new(),
                bytes: 0,
                sha256: None,
            }),
            _ => {}
        }
    }

    if !matches!(inputs.source.as_str(), "server" | "browser") {
        return Err(bad(&"source must be 'server' or 'browser'"));
    }
    check_colours(&inputs.colours, inputs.filaments.len()).map_err(|e| bad(&e))?;
    inputs.height_changes = parse_height_changes(&height_str, inputs.filaments.len().max(1)).map_err(|e| bad(&e))?;
    // An integration key's jobs are its group's.
    if let Some(g) = scope.as_ref().and_then(|s| s.group_id.clone()) {
        match &inputs.group_id {
            Some(given) if *given != g => {
                return Err(api_err(StatusCode::FORBIDDEN, "this key makes jobs for its own group only"));
            }
            _ => inputs.group_id = Some(g),
        }
    }
    if !models.is_empty() && !local_models.is_empty() {
        return Err(bad(&"send the models or name local ones, not both"));
    }
    if models.is_empty() {
        if inputs.source == "server" {
            return Err(bad(&"No model file provided"));
        }
        if local_models.is_empty() {
            return Err(bad(&"model_name is required for browser jobs"));
        }
        models = local_models;
    }

    // The group the job is charged to, and every quota on the way.
    let (tree, viewer) = groups_api::context(&state, &user);
    // Sliced again for another printer: the family's first job.
    let retargeted_root = if retargeted_str.is_empty() {
        None
    } else {
        match state.db.get_job(&retargeted_str) {
            Some(j) if viewer.can_see_job(&tree, &j) => Some(j.retargeted_from.unwrap_or(j.id)),
            _ => return Err(bad(&"retargeted_from: job not found")),
        }
    };
    match &inputs.group_id {
        // A key's own group: its maker (an admin or the group's manager) may.
        Some(g) if scope.as_ref().is_some_and(|s| s.group_id.as_deref() == Some(g.as_str()))
            && tree.get(g).is_some()
            && (viewer.can(Cap::IntegrationsManage) || viewer.can_in(&tree, g, GroupCap::Integrations) || viewer.can_charge(g)) =>
        {
            quota::check(&state.db, &tree, &user, inputs.group_id.as_deref())
                .map_err(|e| api_err(StatusCode::TOO_MANY_REQUESTS, e))?
        }
        Some(g) if tree.get(g).is_none() || !viewer.can_charge(g) => {
            return Err(api_err(StatusCode::FORBIDDEN, "you are not an active member of that group"));
        }
        _ => quota::check(&state.db, &tree, &user, inputs.group_id.as_deref())
            .map_err(|e| api_err(StatusCode::TOO_MANY_REQUESTS, e))?,
    }
    // Overrides may only touch what the caller is allowed to (no G-code).
    let overrides = config_policy::parse(&overrides_str)
        .and_then(|m| config_policy::check(&m, auth::can(&user, Cap::GcodeCustom)).map(|()| m))
        .map_err(|e| bad(&e))?;
    // Settings inside uploaded 3MF models (per object, per part): the same.
    for m in &models {
        crate::model_check::check(std::path::Path::new(&m.path), &m.name, auth::can(&user, Cap::GcodeCustom))
            .map_err(|e| bad(&e))?;
    }
    let plate = if !plate_str.is_empty() {
        JobPlates::parse(&plate_str, models.len()).map_err(|e| bad(&e))?
    } else if models.len() > 1 {
        return Err(bad(&"several models need a plate saying where each goes"));
    } else if placement_str.is_empty() {
        JobPlates::single(None)
    } else {
        JobPlates::single(Some(Placement::parse(&placement_str).map_err(|e| bad(&e))?))
    };
    check_height_change_plates(&inputs.height_changes, plate.plates.len()).map_err(|e| bad(&e))?;
    let proposed = if proposed_str.is_empty() {
        None
    } else if proposed_str.len() > MAX_PROPOSED_BYTES
        || !serde_json::from_str::<Value>(&proposed_str).is_ok_and(|v| v.is_object())
    {
        return Err(bad(&"proposed must be a JSON object (64 KiB at most)"));
    } else {
        Some(proposed_str)
    };
    if inputs.filaments.len() > MAX_FILAMENTS {
        return Err(bad(&format!("at most {MAX_FILAMENTS} filaments per job")));
    }
    if !inputs.bed_type.is_empty() && !crate::printing::BED_TYPES.contains(&inputs.bed_type.as_str()) {
        return Err(bad(&format!("unknown build plate {:?}", inputs.bed_type)));
    }

    let project = if project_str.is_empty() {
        None
    } else {
        let p: JobProject = serde_json::from_str(&project_str).map_err(|e| bad(&format!("project: {e}")))?;
        Some(p.check(&state, &tree, &viewer, scope.as_ref(), &inputs, models.len()).map_err(|(c, e)| api_err(c, e))?)
    };

    let (config_json, nozzle_plan) = match inputs.filaments.first() {
        Some(_) if !inputs.machine.is_empty() && !inputs.process.is_empty() => {
            let (config, plan) = job_config(&state, &inputs, overrides).map_err(|e| bad(&e))?;
            (serde_json::to_string(&Value::Object(config)).unwrap(), plan)
        }
        _ => ("{}".to_string(), None),
    };

    let overrides_json = (!overrides_str.is_empty()).then_some(overrides_str);
    let first_stored = models.iter().find(|m| !m.path.is_empty()).map(|m| m.path.clone()).unwrap_or_default();
    let stored_bytes: i64 = models.iter().filter(|m| !m.path.is_empty()).map(|m| m.bytes).sum();
    let job = state.db.create_job(
        &job_name(&models),
        &first_stored,
        inputs.printer_id.as_deref(),
        &inputs.routing,
        Some(&config_json),
        overrides_json.as_deref(),
        &inputs.source,
        Some(&user.id),
        inputs.group_id.as_deref(),
        stored_bytes,
        None,
    );
    for (i, m) in models.iter().enumerate() {
        state.db.add_job_model(&job.id, i as i64, &m.name, &m.path, m.bytes, m.sha256.as_deref());
    }
    if let Some(root) = &retargeted_root {
        state.db.set_job_retargeted_from(&job.id, root);
    }
    state.db.set_job_inputs(
        &job.id,
        &serde_json::to_string(&inputs).unwrap(),
        proposed.as_deref(),
        Some(&plate.to_json()),
    );
    if let Some(plan) = &nozzle_plan {
        state.db.set_job_nozzle_plan(&job.id, &serde_json::to_string(plan).unwrap());
    }
    uploaded.keep = true;
    let job_id = job.id.clone();
    let mut project_id: Option<String> = None;
    if let Some((project, items)) = project {
        let project = match project {
            Ok(p) => p,
            Err(new) => {
                let (p, _) = state.db.create_project(&crate::db::NewProject {
                    name: &new.name,
                    group_id: inputs.group_id.as_deref(),
                    user_id: Some(&user.id),
                    client_ref: new.client_ref.as_deref(),
                    external_ref: new.external_ref.as_deref(),
                    priority: new.priority.unwrap_or(0),
                    due_at: new.due_at.as_deref(),
                    notes: "",
                });
                p
            }
        };
        let job = state.db.get_job(&job_id).expect("job just created");
        if let Err(e) = crate::projects::link_job(&state, &project, &job, &items) {
            // Checked above; a failure here is a bug, not the caller's.
            eprintln!("job {job_id}: can't count it for project {}: {e}", project.id);
        }
        project_id = Some(project.id);
    }

    if inputs.source == "browser" {
        // The client owns the slicing; the job just tracks it.
        state.db.update_job_status(&job_id, "slicing", 0);
        state.db.update_job_progress(&job_id, 0, "Slicing in browser");
        let job = state.db.get_job(&job_id).expect("job just created");
        let mut body = json!(job);
        body["slice_options"] = browser_slice_options(&state, &job, &config_json);
        body["project_id"] = json!(project_id);
        return Ok((StatusCode::CREATED, Json(body)));
    }

    let job = state.db.get_job(&job_id).expect("job just created");
    let state_clone = state.clone();
    tokio::task::spawn_blocking(move || {
        run_slice(&state_clone, &job_id, &config_json);
    });

    // Without the merged config (hundreds of KB): only a browser that slices
    // needs it at once, and `GET /api/jobs/{id}` has it.
    let mut body = json!(job);
    if let Some(fields) = body.as_object_mut() {
        fields.remove("config_json");
    }
    body["project_id"] = json!(project_id);
    Ok((StatusCode::CREATED, Json(body)))
}

/// `POST /api/jobs`'s optional `project`: the project the job's plates are
/// for (an existing one, or a new one charged to the job's group) and
/// which parts count for which items (omitted: every model becomes an item,
/// as many as it has copies).
#[derive(Deserialize)]
struct JobProject {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    new: Option<NewJobProject>,
    #[serde(default)]
    items: Vec<crate::projects::LinkItem>,
}

#[derive(Deserialize)]
struct NewJobProject {
    name: String,
    #[serde(default)]
    client_ref: Option<String>,
    #[serde(default)]
    external_ref: Option<String>,
    #[serde(default)]
    due_at: Option<String>,
    #[serde(default)]
    priority: Option<i64>,
}

type JobProjectTarget = (Result<crate::db::Project, NewJobProject>, Vec<crate::projects::LinkItem>);

impl JobProject {
    /// Everything the link will need, checked before the job exists.
    fn check(
        self,
        state: &AppState,
        tree: &crate::groups::Tree,
        viewer: &crate::groups::Viewer,
        scope: Option<&crate::integration::Scope>,
        inputs: &JobInputs,
        models: usize,
    ) -> Result<JobProjectTarget, (StatusCode, String)> {
        let bad = |e: String| (StatusCode::BAD_REQUEST, e);
        let target = match (self.project_id, self.new) {
            (Some(id), None) => {
                let p = state
                    .db
                    .get_project(&id)
                    .filter(|p| crate::projects::can_see(tree, viewer, p) && scope.is_none_or(|s| s.covers(p)))
                    .ok_or((StatusCode::NOT_FOUND, "project not found".to_string()))?;
                if !crate::projects::can_edit(tree, viewer, &p) {
                    return Err((StatusCode::FORBIDDEN, "you can't add to that project".into()));
                }
                if let Some(bad_item) = self.items.iter().filter_map(|i| i.item_id.as_ref()).find(|id| {
                    !state.db.get_item(id).is_some_and(|i| i.project_id == p.id)
                }) {
                    return Err(bad(format!("project: no item {bad_item} in that project")));
                }
                Ok(p)
            }
            (None, Some(mut new)) => {
                new.name = new.name.trim().chars().take(200).collect();
                if new.name.is_empty() {
                    return Err(bad("project: a new project needs a name".into()));
                }
                if self.items.iter().any(|i| i.item_id.is_some()) {
                    return Err(bad("project: a new project has no items yet".into()));
                }
                new.due_at = new
                    .due_at
                    .as_deref()
                    .filter(|d| !d.trim().is_empty())
                    .map(crate::projects::parse_due)
                    .transpose()
                    .map_err(bad)?;
                if new.priority.is_some_and(|p| !(-100..=100).contains(&p)) {
                    return Err(bad("project: priority -100 to 100".into()));
                }
                let trim = |v: Option<String>| v.map(|s| s.trim().chars().take(200).collect::<String>()).filter(|s| !s.is_empty());
                new.client_ref = trim(new.client_ref);
                if let Some(c) = scope.and_then(|s| s.client_ref.clone()) {
                    if new.client_ref.as_ref().is_some_and(|x| *x != c) {
                        return Err((StatusCode::FORBIDDEN, "project: this key makes projects for its own client only".into()));
                    }
                    new.client_ref = Some(c);
                }
                new.external_ref = trim(new.external_ref);
                if let Some(ext) = &new.external_ref {
                    if state.db.project_by_external_ref(inputs.group_id.as_deref(), ext).is_some() {
                        return Err((StatusCode::CONFLICT, "project: a project with this external_ref exists; add to it by project_id".into()));
                    }
                }
                Err(new)
            }
            _ => return Err(bad("project: give project_id or new".into())),
        };
        let mut seen = Vec::new();
        for i in &self.items {
            match i.model {
                Some(m) if m >= 0 && (m as usize) < models => {
                    if seen.contains(&m) {
                        return Err(bad(format!("project: model {m} is given twice")));
                    }
                    seen.push(m);
                }
                None if models == 1 => {}
                _ => return Err(bad("project: each item names one of the job's models (model: 0-based)".into())),
            }
            if i.quantity.is_some_and(|q| !(1..=crate::projects::MAX_QUANTITY).contains(&q)) {
                return Err(bad(format!("project: quantity 1 to {}", crate::projects::MAX_QUANTITY)));
            }
        }
        Ok((target, self.items))
    }
}

/// The config a job slices with: its profiles resolved, the overrides on
/// top, its build plate, and on dual-nozzle printers each filament's
/// nozzle (src/nozzles.rs; unless the overrides name a filament map).
fn job_config(
    state: &AppState,
    inputs: &JobInputs,
    overrides: serde_json::Map<String, Value>,
) -> Result<(serde_json::Map<String, Value>, Option<nozzles::Plan>), String> {
    let filaments: Vec<&str> = inputs.filaments.iter().map(String::as_str).collect();
    let config_str = state
        .profile_store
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
    let plan = if map_given { None } else { plan_nozzles(state, inputs, &config) };
    if let Some(plan) = &plan {
        config.insert("filament_map_mode".into(), json!("Manual"));
        config.insert("filament_map".into(), json!(plan.map().iter().map(i64::to_string).collect::<Vec<_>>()));
    }
    Ok((config, plan))
}

/// A job's filament colours: one `#RRGGBB` (or `#RRGGBBAA`) per filament,
/// "" for the profile's own, or none at all.
fn check_colours(colours: &[String], filaments: usize) -> Result<(), String> {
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

/// Each filament's nozzle on a dual-nozzle printer (src/nozzles.rs), from
/// the printers the job may go to: the one picked, else every printer
/// whose model and nozzle make the job's machine profile. Their priority
/// when they agree on one, else the default.
fn plan_nozzles(state: &AppState, inputs: &JobInputs, config: &serde_json::Map<String, Value>) -> Option<nozzles::Plan> {
    if !state.profile_store.maps_filaments_to_nozzles(&inputs.machine) {
        return None;
    }
    let printers = state.db.list_printers();
    let targets: Vec<&crate::db::Printer> = match inputs.printer_id.as_deref() {
        Some(id) => printers.iter().filter(|p| p.id == id).collect(),
        None => printers
            .iter()
            .filter(|p| {
                state.profile_store.resolve_machine_variant(&p.machine_profile, &p.nozzle_diameter).as_deref()
                    == Some(inputs.machine.as_str())
            })
            .collect(),
    };
    let mut priorities = targets.iter().filter_map(|p| nozzles::Priority::parse(&p.nozzle_priority));
    let priority = match priorities.next() {
        Some(first) if priorities.all(|p| p == first) => first,
        _ => nozzles::Priority::SupportRight,
    };
    let statuses: Vec<_> = targets.iter().filter_map(|p| state.printer_status(&p.id)).collect();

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
            let info = state.profile_store.filament_info(name);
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

/// What the Slice page shows before slicing: the nozzle each filament
/// would get (`plan`: null where the slicer chooses).
#[derive(Deserialize)]
struct NozzlePlanQuery {
    machine: String,
    process: String,
    filaments: Vec<String>,
    #[serde(default)]
    overrides: serde_json::Map<String, Value>,
    #[serde(default)]
    printer_id: Option<String>,
    #[serde(default)]
    colours: Vec<String>,
}

async fn nozzle_plan(
    State(state): State<Arc<AppState>>,
    Json(q): Json<NozzlePlanQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let bad = |e: &str| api_err(StatusCode::BAD_REQUEST, e);
    if q.filaments.is_empty() || q.filaments.len() > MAX_FILAMENTS {
        return Err(bad(&format!("1 to {MAX_FILAMENTS} filaments")));
    }
    if !state.profile_store.maps_filaments_to_nozzles(&q.machine) {
        return Ok(Json(json!({"plan": null})));
    }
    check_colours(&q.colours, q.filaments.len()).map_err(|e| bad(&e))?;
    let inputs = JobInputs {
        machine: q.machine,
        process: q.process,
        filaments: q.filaments,
        printer_id: q.printer_id.filter(|id| !id.is_empty()),
        colours: q.colours,
        ..Default::default()
    };
    let (_, plan) = job_config(&state, &inputs, q.overrides).map_err(|e| bad(&e))?;
    Ok(Json(json!({"plan": plan})))
}

fn gcode_output_path(state: &AppState, job_id: &str) -> String {
    let gcode_dir = state.data_dir.join("gcode");
    std::fs::create_dir_all(&gcode_dir).ok();
    gcode_dir
        .join(format!("{job_id}.gcode"))
        .to_string_lossy()
        .to_string()
}

/// Record a finished slice: job row, slice-library row.
pub(crate) fn finish_job(
    state: &AppState,
    job_id: &str,
    gcode_path: &str,
    print_time_sec: f64,
    filament_used_g: f64,
    warnings: &[String],
) {
    let file_size = std::fs::metadata(gcode_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);
    // Settings libslic3r doesn't know (vendor profiles carry a few dozen)
    // are worth a line in the log, not a warning on every job.
    let (technical, warnings): (Vec<&String>, Vec<&String>) =
        warnings.iter().partition(|w| w.starts_with("ignored ") && w.contains("config keys unknown to libslic3r"));
    for w in technical {
        println!("job {job_id}: {w}");
    }
    let warnings_json = if warnings.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&warnings).unwrap())
    };
    state.db.complete_job(
        job_id,
        gcode_path,
        print_time_sec,
        filament_used_g,
        warnings_json.as_deref(),
    );
    state.db.add_job_stored_bytes(job_id, file_size);
    if let Some(job) = state.db.get_job(job_id) {
        state.db.create_slice(
            job_id,
            &job.model_name,
            gcode_path,
            print_time_sec,
            filament_used_g,
            file_size,
        );
    }
}

/// The vendor model id for a merged config's `printer_model`.
pub(crate) fn printer_model_id(state: &AppState, config_json: &str) -> Option<String> {
    let config: Value = serde_json::from_str(config_json).ok()?;
    let model = config.get("printer_model")?.as_str()?;
    state
        .profile_store
        .machine_model(model)
        .and_then(|m| m.model_id.clone())
        .or_else(|| crate::bambu::models::id_for(model).map(String::from))
}

/// A job's printable package path, next to its G-code.
pub(crate) fn package_output_path(state: &AppState, job_id: &str) -> String {
    let dir = state.data_dir.join("gcode");
    std::fs::create_dir_all(&dir).ok();
    dir.join(format!("{job_id}.gcode.3mf")).to_string_lossy().to_string()
}

/// Is the config for a Bambu Lab printer? (Sliced projects are their format.)
fn is_bambu_config(config_json: &str) -> bool {
    serde_json::from_str::<Value>(config_json)
        .ok()
        .and_then(|c| c.get("printer_model")?.as_str().map(|m| m.starts_with("Bambu Lab")))
        .unwrap_or(false)
}

/// What the browser engine should produce besides G-code for this job
/// (see `SliceOptions` in web/src/engine/types.ts).
fn browser_slice_options(state: &AppState, job: &Job, config_json: &str) -> Value {
    let bambu = is_bambu_config(config_json);
    let overlay = crate::overlay::overlay_for_job(state, job);
    let plates = job_plates(job);
    json!({
        // Several plates go into one package, whatever the printer.
        "package": bambu || plates.several(),
        "printer_model_id": if bambu { printer_model_id(state, config_json).unwrap_or_default() } else { String::new() },
        "model_name": job.model_name,
        // Every part on every plate, by model index (the engine stages the
        // models in that order); a single plate also goes as `plate` and a
        // single part as `placement`, for engines from before them.
        "plates": plates.plates,
        "plate": if plates.several() { Value::Null } else { json!(plates.plates[0]) },
        "models": state.db.job_models(&job.id).iter().map(|m| json!({"name": m.name})).collect::<Vec<_>>(),
        "label": overlay.label,
        "logo_url": overlay.logo.as_ref().and(job.group_id.as_ref()).map(|g| format!("/api/groups/{g}/overlay/logo")),
        "placement": job_placement(job),
        "height_changes": job_inputs(job).map(|i| i.height_changes).unwrap_or_default(),
    })
}

/// Package (Bambu printers: the format is theirs; any printer for several
/// plates, which only a package holds together) and thumbnail overlay for
/// a server slice.
fn slice_options(state: &AppState, job_id: &str, config_json: &str) -> slicer::SliceOptions {
    let mut options = slicer::SliceOptions::default();
    let job = state.db.get_job(job_id);
    if is_bambu_config(config_json) {
        options.package_path = package_output_path(state, job_id);
        options.printer_model_id = printer_model_id(state, config_json).unwrap_or_default();
    } else if job.as_ref().is_some_and(|j| job_plates(j).several()) {
        options.package_path = package_output_path(state, job_id);
    }
    if let Some(job) = job {
        for c in job_inputs(&job).map(|i| i.height_changes).unwrap_or_default() {
            options.height_z.push(c.z);
            options.height_kind.push(match c.kind {
                HeightChangeKind::Filament => 0,
                HeightChangeKind::Pause => 1,
                HeightChangeKind::Swap => 2,
            });
            options.height_filament.push(c.filament.unwrap_or(1));
            options.height_plate.push(c.plate.unwrap_or(0));
        }
        let overlay = crate::overlay::overlay_for_job(state, &job);
        options.font_path = crate::overlay::font_path();
        options.label = overlay.label;
        if let Some((rgba, w, h)) = overlay.logo {
            options.logo_rgba = rgba;
            options.logo_width = w;
            options.logo_height = h;
        }
    }
    options
}

/// What the server's slicer gets for a job: each stored model with the
/// placements of its copies, each on its plate.
fn model_inputs(state: &AppState, job: &Job) -> Result<Vec<slicer::ModelInput>, String> {
    let mut models = state.db.job_models(&job.id);
    if models.is_empty() && !job.model_path.is_empty() {
        // A job from before job_models was backfilled.
        models.push(crate::db::JobModel {
            idx: 0,
            name: job.model_name.clone(),
            path: job.model_path.clone(),
            bytes: 0,
            sha256: None,
        });
    }
    let plates = job_plates(job);
    models
        .iter()
        .enumerate()
        .map(|(i, m)| {
            if m.path.is_empty() {
                return Err(format!("{} stayed in the browser that sliced it", m.name));
            }
            let mut input = slicer::ModelInput {
                path: m.path.clone(),
                name: m.name.clone(),
                rotations: Vec::new(),
                offsets: Vec::new(),
                plates: Vec::new(),
            };
            for (plate, o) in plates.parts_by_plate().filter(|(_, o)| o.model == i) {
                if let Some(p) = &o.placement {
                    input.rotations.extend(p.rotation);
                    input.offsets.extend(p.offset);
                    input.plates.push(plate as u32);
                }
            }
            Ok(input)
        })
        .collect()
}

/// The job's plates; stored plates were checked when the job was created
/// (one bare plate: jobs from before several). Jobs from before plates
/// have one model, maybe placed.
pub(crate) fn job_plates(job: &Job) -> JobPlates {
    job.plate_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_else(|| {
            JobPlates::single(job.placement_json.as_deref().and_then(|j| serde_json::from_str(j).ok()))
        })
}

/// The placement of a single-part job (engines from before plates take
/// only that).
fn job_placement(job: &Job) -> Option<Placement> {
    job_plates(job).lone_part().and_then(|o| o.placement.clone())
}

/// Read a freshly written package, attach it to the job (sendable now) and
/// check its G-code (src/safety.rs). `own_file`: the package is a file of
/// its own (a `.gcode.3mf`), not the job's G-code itself, so it counts
/// towards the job's storage too. Blocking: the check reads all of the
/// G-code. Returns whether the job has a package now.
pub(crate) fn record_package(state: &AppState, job_id: &str, path: &str, own_file: bool) -> bool {
    match crate::package::inspect(std::path::Path::new(path)) {
        Ok(mut pkg) => {
            // The job's own G-code: where its comments are silent, what the
            // slicer reported stands (the check raises it if the G-code
            // takes more, never lowers it).
            if !own_file {
                if let Some(job) = state.db.get_job(job_id).filter(|_| pkg.plates.len() == 1) {
                    for plate in &mut pkg.plates {
                        plate.print_time_sec = plate.print_time_sec.or(job.print_time_sec.filter(|t| *t > 0.0));
                        plate.weight_g = plate.weight_g.or(job.filament_used_g.filter(|g| *g > 0.0));
                    }
                }
            }
            state
                .db
                .set_job_package(job_id, path, &serde_json::to_string(&pkg).expect("packages serialize"));
            if own_file {
                let size = std::fs::metadata(path).map(|m| m.len() as i64).unwrap_or(0);
                state.db.add_job_stored_bytes(job_id, size);
            }
            if let Err(e) = crate::safety::check_job(state, job_id) {
                eprintln!("job {job_id}: can't check its G-code: {e}");
            }
            true
        }
        Err(e) => {
            eprintln!("job {job_id}: the sliced file {path} is unreadable: {e}");
            false
        }
    }
}

pub(crate) fn run_slice(state: &Arc<AppState>, job_id: &str, config_json: &str) {
    // One slice at a time: wait for the engine before leaving "queued".
    let handle = state.slicer.lock().unwrap();

    // Cancelled while waiting in the queue? Then don't start.
    let job = match state.db.get_job(job_id) {
        Some(job) if job.status == "queued" => job,
        _ => {
            progress::clear(job_id);
            return;
        }
    };
    state.db.update_job_status(job_id, "slicing", 0);
    let models = match model_inputs(state, &job) {
        Ok(models) => models,
        Err(e) => {
            drop(handle);
            progress::clear(job_id);
            state.db.fail_job(job_id, &e);
            state.db.cancel_queued_for_job(job_id, "its job failed to slice");
            println!("job {job_id}: failed: {e}");
            return;
        }
    };

    let output_path = gcode_output_path(state, job_id);
    let options = slice_options(state, job_id, config_json);
    crate::live::start(job_id);
    let result = handle.0.slice(job_id, &models, config_json, &output_path, &options);
    crate::live::finish(job_id);
    drop(handle);
    progress::clear(job_id);

    let warnings: Vec<String> = result.warnings.iter().map(|w| w.to_string()).collect();
    for w in &warnings {
        println!("job {job_id}: slicer warning: {w}");
    }

    if result.success {
        finish_job(
            state,
            job_id,
            &result.gcode_path,
            result.print_time_sec,
            result.filament_used_g,
            &warnings,
        );
        // Bambu printers take the sliced project; everything else the G-code.
        if !result.package_path.is_empty() {
            record_package(state, job_id, &result.package_path, true);
        } else {
            record_package(state, job_id, &result.gcode_path, false);
        }
        println!(
            "job {job_id}: sliced OK ({} plate(s), {} layers, {:.0} s, {:.1} g)",
            result.plates, result.layer_count, result.print_time_sec, result.filament_used_g
        );
    } else if result.cancelled {
        state.db.cancel_job(job_id);
        println!("job {job_id}: cancelled");
    } else {
        state.db.fail_job(job_id, &result.error);
        state.db.cancel_queued_for_job(job_id, "its job failed to slice");
        println!("job {job_id}: failed: {}", result.error);
        crate::feedback::slice_failed(&state.db, job_id, &result.error, "server");
    }
}

async fn cancel_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> StatusCode {
    // The creator, whoever manages the job's group, and admins.
    let Ok((job, tree, viewer)) = visible_job(&state, &user, &id) else {
        return StatusCode::NOT_FOUND;
    };
    if !viewer.owns_job(&tree, &job) {
        return StatusCode::FORBIDDEN;
    }
    // Flag first so a running slice stops at its next checkpoint; the DB row
    // flips to "cancelled" here (queued/slicing only) and run_slice confirms.
    progress::request_cancel(&id);
    if state.db.cancel_job(&id) {
        StatusCode::OK
    } else {
        progress::clear(&id);
        StatusCode::NOT_FOUND
    }
}

// -- Browser-sourced jobs --

#[derive(Deserialize)]
struct ProgressUpdate {
    percent: i32,
    message: Option<String>,
}

/// Progress tick from the browser engine.
async fn update_job_progress(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<ProgressUpdate>,
) -> StatusCode {
    if let Err(code) = own_job(&state, &user, &id) {
        return code;
    }
    match state.db.get_job(&id) {
        Some(job) if job.source != "browser" => StatusCode::BAD_REQUEST,
        Some(job) if job.status == "slicing" => {
            state
                .db
                .update_job_progress(&id, body.percent, body.message.as_deref().unwrap_or(""));
            StatusCode::OK
        }
        // Cancelled or finished: tell the client to stop.
        Some(_) => StatusCode::CONFLICT,
        None => StatusCode::NOT_FOUND,
    }
}

/// The browser engine finished: receive the G-code and the statistics it
/// computed, and file them exactly like a server-sliced job. (The models
/// came with the job, unless they stayed in the browser.)
async fn upload_job_result(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    mut multipart: Multipart,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let err = |code: StatusCode, msg: &str| (code, Json(json!({"error": msg})));

    let Ok(job) = own_job(&state, &user, &id) else {
        return Err(err(StatusCode::NOT_FOUND, "job not found"));
    };
    if job.source != "browser" {
        return Err(err(StatusCode::BAD_REQUEST, "not a browser job"));
    }
    if job.status != "slicing" {
        return Err(err(StatusCode::CONFLICT, &format!("job is {}", job.status)));
    }

    let mut gcode: Option<axum::body::Bytes> = None;
    let mut package: Option<axum::body::Bytes> = None;
    let mut print_time_sec = 0.0_f64;
    let mut filament_used_g = 0.0_f64;
    let mut warnings: Vec<String> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| err(StatusCode::BAD_REQUEST, &e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "gcode" => {
                gcode = Some(
                    field
                        .bytes()
                        .await
                        .map_err(|e| err(StatusCode::BAD_REQUEST, &e.to_string()))?,
                );
            }
            "package" => {
                package = Some(
                    field
                        .bytes()
                        .await
                        .map_err(|e| err(StatusCode::BAD_REQUEST, &e.to_string()))?,
                );
            }
            "print_time_sec" => {
                print_time_sec = field.text().await.ok().and_then(|t| t.parse().ok()).unwrap_or(0.0);
            }
            "filament_used_g" => {
                filament_used_g = field.text().await.ok().and_then(|t| t.parse().ok()).unwrap_or(0.0);
            }
            "warnings" => {
                if let Ok(text) = field.text().await {
                    warnings = serde_json::from_str(&text).unwrap_or_default();
                }
            }
            _ => {}
        }
    }

    let Some(gcode) = gcode else {
        return Err(err(StatusCode::BAD_REQUEST, "no gcode field"));
    };
    if gcode.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "empty gcode"));
    }
    // `gcode` is plate 1's; only the package holds the others.
    if job_plates(&job).several() && package.as_ref().is_none_or(|p| p.is_empty()) {
        return Err(err(StatusCode::BAD_REQUEST, "a job with several plates needs its package"));
    }

    let output_path = gcode_output_path(&state, &id);
    std::fs::write(&output_path, &gcode)
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    finish_job(&state, &id, &output_path, print_time_sec, filament_used_g, &warnings);
    // The client's numbers and G-code are whatever it sent: check them
    // like an upload's (off the async runtime; it reads every line).
    let package = package.filter(|p| !p.is_empty());
    let checker = state.clone();
    let job_id = id.clone();
    tokio::task::spawn_blocking(move || match package {
        Some(pkg) => {
            let path = package_output_path(&checker, &job_id);
            match std::fs::write(&path, &pkg) {
                Ok(()) => {
                    record_package(&checker, &job_id, &path, true);
                }
                Err(e) => eprintln!("job {job_id}: can't store the sliced project: {e}"),
            }
        }
        // Plain G-code is its own package; if it can't be one, the job
        // can't be sent, but its numbers still count.
        None => {
            if !record_package(&checker, &job_id, &output_path, false) {
                crate::safety::settle_gcode_stats(&checker, &job_id, &output_path);
            }
        }
    })
    .await
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    println!(
        "job {id}: browser slice uploaded ({} bytes, {:.0} s, {:.1} g)",
        gcode.len(),
        print_time_sec,
        filament_used_g
    );

    let job = state.db.get_job(&id).unwrap();
    Ok(Json(json!(job)))
}

#[derive(Deserialize)]
struct FailRequest {
    error: String,
}

/// The browser engine failed.
async fn fail_job(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<FailRequest>,
) -> StatusCode {
    if let Err(code) = own_job(&state, &user, &id) {
        return code;
    }
    match state.db.get_job(&id) {
        Some(job) if job.source != "browser" => StatusCode::BAD_REQUEST,
        Some(job) if job.status == "slicing" => {
            state.db.fail_job(&id, &body.error);
            println!("job {id}: browser slice failed: {}", body.error);
            crate::feedback::slice_failed(&state.db, &id, &body.error, "browser");
            StatusCode::OK
        }
        Some(_) => StatusCode::CONFLICT,
        None => StatusCode::NOT_FOUND,
    }
}

// -- Slices --

async fn list_slices(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Query(q): Query<JobQuery>,
) -> Json<Value> {
    let (tree, viewer) = groups_api::context(&state, &user);
    let slices = state.db.list_slices_filtered(&job_filter(&tree, &viewer, &q));
    Json(json!(slices))
}

async fn download_gcode(
    State(state): State<Arc<AppState>>,
    Extension(CurrentUser(user)): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    let slice = state
        .db
        .get_slice(&id)
        .filter(|s| visible_job(&state, &user, &s.job_id).is_ok());
    match slice {
        Some(s) => {
            let path = std::path::Path::new(&s.gcode_path);
            if path.exists() {
                let data = std::fs::read(path).unwrap();
                let filename = path.file_name().unwrap().to_string_lossy().to_string();
                (
                    StatusCode::OK,
                    [
                        ("content-type", "application/octet-stream".to_string()),
                        (
                            "content-disposition",
                            format!("attachment; filename=\"{filename}\""),
                        ),
                    ],
                    data,
                )
                    .into_response()
            } else {
                (StatusCode::NOT_FOUND, "G-code file not found").into_response()
            }
        }
        None => (StatusCode::NOT_FOUND, "Slice not found").into_response(),
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    // Public routes — no auth required. From the internet only passkey
    // sign-in and invite links answer (auth::remote_gate).
    let public = Router::new()
        .route("/api/health", get(health))
        .merge(auth_api::public_routes())
        .merge(join_api::public_routes())
        .merge(crate::shares::public_routes())
        .route_layer(middleware::from_fn(auth::remote_gate))
        .with_state(state.clone());

    // Protected routes — a session cookie or an API key (see src/auth.rs).
    // Admin-only handlers check the role themselves.
    let protected = Router::new()
        .merge(auth_api::protected_routes())
        .merge(groups_api::routes())
        .merge(join_api::protected_routes())
        .route("/api/profiles/machine-models", get(list_machine_models))
        .route("/api/profiles/machines", get(list_machines))
        .route("/api/profiles/processes", get(list_processes))
        .route("/api/profiles/filaments", get(list_filaments))
        .route("/api/profiles/resolve", get(resolve_profiles))
        .route("/api/nozzle-plan", post(nozzle_plan))
        .route("/api/profiles/resolve-single", get(resolve_single_profile))
        .route("/api/discovery", get(list_discovered))
        .merge(printers_api::routes())
        .merge(prints_api::routes())
        .merge(crate::live::routes())
        .merge(crate::print_host::routes())
        .merge(crate::mcp::routes())
        .merge(crate::projects_api::routes())
        .merge(crate::queue_api::routes())
        .merge(crate::pools::routes())
        .merge(crate::inventory_api::routes())
        .merge(crate::integration::routes())
        .merge(crate::webhooks::routes())
        .merge(crate::notifications::routes())
        .merge(crate::dispatch::routes())
        .merge(crate::autoplate::routes())
        .merge(crate::preview_api::routes())
        .merge(overlay::routes())
        .merge(crate::farm_api::routes())
        .merge(crate::printer_thumbs::routes())
        .merge(crate::videos::routes())
        .merge(crate::feedback_api::routes())
        .merge(crate::reports_api::routes())
        .merge(crate::roles_api::routes())
        .merge(crate::access_api::routes())
        .merge(crate::labels::routes())
        .merge(crate::folders::routes())
        .merge(crate::shares::routes())
        .merge(crate::sessions_api::routes())
        .merge(crate::audit::routes())
        .route(
            "/api/custom-profiles",
            get(list_custom_profiles).post(create_custom_profile),
        )
        .route(
            "/api/custom-profiles/{id}",
            get(get_custom_profile)
                .put(update_custom_profile)
                .delete(delete_custom_profile),
        )
        .route("/api/status", get(server_status))
        .route("/api/prices", get(get_prices))
        .route("/api/jobs", get(list_jobs).post(create_job))
        .route("/api/jobs/delete", post(delete_jobs))
        .route("/api/jobs/{id}", get(get_job).put(update_job).delete(delete_job))
        .route("/api/jobs/{id}/model", get(download_model))
        .route("/api/jobs/{id}/models/{idx}", get(download_job_model))
        .route("/api/jobs/{id}/cancel", post(cancel_job))
        .route("/api/jobs/{id}/progress", post(update_job_progress))
        .route("/api/jobs/{id}/result", post(upload_job_result))
        .route("/api/jobs/{id}/fail", post(fail_job))
        .route("/api/slices", get(list_slices))
        .route("/api/slices/{id}/download", get(download_gcode))
        .layer(DefaultBodyLimit::max(500 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(state.clone(), auth::require_auth))
        .with_state(state);
    // The MCP endpoint's tools are requests through these same routes.
    crate::mcp::install(protected.clone());

    let static_files = ServeDir::new("dist/web")
        .append_index_html_on_directories(true)
        .fallback(tower_http::services::ServeFile::new("dist/web/index.html"));

    public
        .merge(protected)
        .fallback_service(static_files)
        // Cross-origin isolation: the multithreaded WebAssembly engine needs
        // SharedArrayBuffer, which browsers only enable on isolated pages.
        // Every asset is same-origin, so require-corp costs nothing.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::HeaderName::from_static("cross-origin-opener-policy"),
            header::HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::HeaderName::from_static("cross-origin-embedder-policy"),
            header::HeaderValue::from_static("require-corp"),
        ))
        .layer(middleware::from_fn(set_cache_control))
}

/// Adds `cache_control`'s header to responses that don't name one.
async fn set_cache_control(
    req: axum::extract::Request,
    next: middleware::Next,
) -> axum::response::Response {
    let service_worker = req.uri().path() == "/sw.js";
    let mut res = next.run(req).await;
    if !res.headers().contains_key(header::CACHE_CONTROL) {
        if let Some(value) = cache_control(service_worker, &res) {
            res.headers_mut().insert(header::CACHE_CONTROL, value);
        }
    }
    res
}

/// `Cache-Control` for what must be fetched again every time. The app's
/// pages: `no-cache` because index.html names the build's hashed bundles,
/// so it is fetched again after a deploy (web/src/appUpdate.ts relies on
/// it); `no-transform` keeps a proxy from rewriting them: Cloudflare's Web
/// Analytics injects a beacon script from its own origin, which
/// require-corp blocks on every page load. The service worker (`/sw.js`)
/// and the web app manifest: `no-cache`, so a new build's are picked up.
fn cache_control(service_worker: bool, res: &axum::response::Response) -> Option<header::HeaderValue> {
    let content_type = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if content_type.starts_with("text/html") {
        Some(header::HeaderValue::from_static("no-cache, no-transform"))
    } else if service_worker || content_type.starts_with("application/manifest+json") {
        Some(header::HeaderValue::from_static("no-cache"))
    } else {
        None
    }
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

    #[test]
    fn pages_are_not_transformed() {
        let res = |ty: &str| {
            let mut r = axum::response::Response::new(axum::body::Body::empty());
            r.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_str(ty).unwrap());
            r
        };
        assert_eq!(
            cache_control(false, &res("text/html; charset=utf-8")).unwrap(),
            "no-cache, no-transform"
        );
        assert!(cache_control(false, &res("application/javascript")).is_none());
        assert!(cache_control(false, &res("text/javascript")).is_none());
        assert!(cache_control(false, &res("application/json")).is_none());
    }

    #[test]
    fn service_worker_and_manifest_are_revalidated() {
        let res = |ty: &str| {
            let mut r = axum::response::Response::new(axum::body::Body::empty());
            r.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_str(ty).unwrap());
            r
        };
        assert_eq!(cache_control(true, &res("text/javascript")).unwrap(), "no-cache");
        assert_eq!(cache_control(false, &res("application/manifest+json")).unwrap(), "no-cache");
        // A 304 carries no content type: the path still decides.
        let bare = axum::response::Response::new(axum::body::Body::empty());
        assert_eq!(cache_control(true, &bare).unwrap(), "no-cache");
        assert!(cache_control(false, &bare).is_none());
    }
}
