//! `/api/inventory`: filament stocks, spools, usage, and refill orders
//! (src/inventory.rs has the rules).
//!
//! Every signed-in account sees what there is: the farm shares it. Changing
//! a stock, prices, and orders are for the people who run it (its managers,
//! and `inventory.manage`). Saying which spool is in a tray is for whoever
//! may change that printer's plate and nozzle (`equipment::may_set`).

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::audit::{self, Target};
use crate::auth::{self, CurrentUser};
use crate::db::{By, Db, Filament, Holding, NewSpool, Order, Spool, Stock, User};
use crate::inventory::{self, HOLDER, Level};
use crate::permissions::Cap;
use crate::server::AppState;

type ApiError = (StatusCode, Json<Value>);
type Reply = Result<Json<Value>, ApiError>;
type App = State<Arc<AppState>>;
type Me = Extension<CurrentUser>;

/// The most spools one entry adds at once: more is a typing mistake.
const MAX_SPOOLS: i64 = 1000;

fn api_err(code: StatusCode, msg: impl Into<String>) -> ApiError {
    (code, Json(json!({"error": msg.into()})))
}

fn bad(msg: impl Into<String>) -> ApiError {
    api_err(StatusCode::BAD_REQUEST, msg)
}

fn conflict(msg: impl Into<String>) -> ApiError {
    api_err(StatusCode::CONFLICT, msg)
}

fn missing(what: &str) -> ApiError {
    api_err(StatusCode::NOT_FOUND, format!("no such {what}"))
}

// -- Who may ------------------------------------------------------------------------

/// The stock, if `user` runs it.
fn run_stock(db: &Db, user: &User, id: &str) -> Result<Stock, ApiError> {
    let stock = db.list_stocks().into_iter().find(|s| s.id == id).ok_or_else(|| missing("stock"))?;
    if inventory::managed_stocks(db, user).contains(&stock.id) {
        Ok(stock)
    } else {
        Err(api_err(StatusCode::FORBIDDEN, format!("you don't manage {}; ask one of its managers", stock.name)))
    }
}

fn runs_any(db: &Db, user: &User) -> Result<(), ApiError> {
    if inventory::managed_stocks(db, user).is_empty() {
        Err(api_err(StatusCode::FORBIDDEN, "only people who manage a filament stock can do that"))
    } else {
        Ok(())
    }
}

fn by(user: &User) -> By<'_> {
    By { user: Some(&user.username), note: "" }
}

fn filament(db: &Db, id: &str) -> Result<Filament, ApiError> {
    db.get_filament(id).ok_or_else(|| missing("filament"))
}

fn spool(db: &Db, id: i64) -> Result<Spool, ApiError> {
    db.get_spool(id).ok_or_else(|| missing("spool"))
}

fn text(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

fn spool_count(n: i64) -> Result<i64, ApiError> {
    if (0..=MAX_SPOOLS).contains(&n) { Ok(n) } else { Err(bad(format!("spools: 0 to {MAX_SPOOLS}"))) }
}

// -- The overview -------------------------------------------------------------------

/// Prices and links are for the people who order.
fn filament_json(f: &Filament, orders: bool) -> Value {
    let mut v = json!(f);
    if !orders {
        for key in ["price", "supplier", "url", "sku"] {
            v.as_object_mut().unwrap().remove(key);
        }
    }
    v
}

fn holding_json(h: &Holding, l: &Level) -> Value {
    json!({
        "stock_id": h.stock_id,
        "filament_id": h.filament_id,
        "unopened": h.unopened,
        "labelled": h.labelled,
        "sealed": l.sealed,
        "open": h.open,
        "on_hand_g": l.on_hand_g,
        "on_order": h.on_order,
        "min_spools": h.min_spools,
        "target_spools": h.target_spools,
        "used_g": h.used_g,
        "per_day_g": l.per_day_g,
        "days_left": l.days_left,
        "state": l.state,
        "order_spools": l.order_spools,
    })
}

/// Every holding with its filament and level.
fn levels(db: &Db) -> Vec<(Holding, Filament, Level)> {
    let rules = inventory::rules(db);
    let filaments = db.list_filaments();
    db.list_holdings()
        .into_iter()
        .filter_map(|h| {
            let f = filaments.iter().find(|f| f.id == h.filament_id)?.clone();
            let l = inventory::level(&h, &f, rules);
            Some((h, f, l))
        })
        .collect()
}

/// Loaded trays nobody has said the spool of, and printers that can't say
/// what's on their holder.
fn unknown_trays(state: &AppState) -> Vec<Value> {
    let printers = state.db.list_printers();
    let mut out = Vec::new();
    for status in state.printers.statuses().iter().filter(|s| s.online) {
        let Some(printer) = printers.iter().find(|p| p.id == status.printer_id) else { continue };
        let spools = state.db.spools_in(&printer.id);
        if status.ams.is_empty() && status.external.is_empty() && spools.is_empty() {
            out.push(json!({
                "printer_id": printer.id,
                "printer_name": printer.name,
                "slot": HOLDER,
                "label": "Spool holder",
                "tagged": false,
            }));
        }
        for t in status.loaded_trays() {
            if spools.iter().any(|s| s.slot == Some(t.slot)) {
                continue;
            }
            out.push(json!({
                "printer_id": printer.id,
                "printer_name": printer.name,
                "slot": t.slot,
                "label": crate::specialty::slot_label(t),
                "material": t.material,
                "name": t.name,
                "color": t.color,
                "filament_id": t.filament_id,
                "tagged": t.tag.is_some(),
            }));
        }
    }
    out
}

/// `GET /api/inventory`: stocks, filaments, levels, and trays with a spool
/// nobody has named.
async fn overview(State(state): App, Extension(CurrentUser(user)): Me) -> Json<Value> {
    let db = &state.db;
    let managed = inventory::managed_stocks(db, &user);
    let orders = !managed.is_empty();
    let rules = inventory::rules(db);
    Json(json!({
        "stocks": db.list_stocks().iter().map(|s| json!({
            "id": s.id,
            "name": s.name,
            "is_default": s.is_default,
            "managers": s.managers.iter().map(|(id, name)| json!({"id": id, "username": name})).collect::<Vec<_>>(),
            "printer_ids": s.printer_ids,
            "can_manage": managed.contains(&s.id),
        })).collect::<Vec<_>>(),
        "filaments": db.list_filaments().iter().map(|f| filament_json(f, orders)).collect::<Vec<_>>(),
        "levels": levels(db).iter().map(|(h, _, l)| holding_json(h, l)).collect::<Vec<_>>(),
        "unknown_trays": unknown_trays(&state),
        "settings": {"lead_days": rules.lead_days, "cover_days": rules.cover_days},
        "currency": crate::cost::Prices::load(db).currency,
        "can_manage_all": auth::can(&user, Cap::InventoryManage),
        // To pick a stock's managers from.
        "people": auth::can(&user, Cap::InventoryManage).then(|| {
            db.list_users()
                .iter()
                .filter(|u| u.kind == "full" && u.suspended_at.is_none())
                .map(|u| json!({"id": u.id, "username": u.username}))
                .collect::<Vec<_>>()
        }),
    }))
}

/// `GET /api/inventory/alerts`: what to order, in the stocks the caller
/// runs. The app's banner.
async fn alerts(State(state): App, Extension(CurrentUser(user)): Me) -> Json<Value> {
    let db = &state.db;
    let managed = inventory::managed_stocks(db, &user);
    if managed.is_empty() {
        return Json(json!({"low": []}));
    }
    let stocks = db.list_stocks();
    let drafts: Vec<Order> = db.list_orders().into_iter().filter(|o| o.status == "draft").collect();
    let low: Vec<Value> = levels(db)
        .iter()
        .filter(|(h, _, l)| l.order_spools > 0 && managed.contains(&h.stock_id))
        .map(|(h, f, l)| {
            json!({
                "stock_id": h.stock_id,
                "stock": stocks.iter().find(|s| s.id == h.stock_id).map(|s| &s.name),
                "filament_id": f.id,
                "name": f.name,
                "color_name": f.color_name,
                "color": f.color,
                "state": l.state,
                "on_hand_g": l.on_hand_g,
                "days_left": l.days_left,
                "order_spools": l.order_spools,
                "draft": drafts.iter().find(|o| o.stock_id == h.stock_id && o.lines.iter().any(|x| x.filament_id == f.id)).map(|o| o.id),
            })
        })
        .collect();
    Json(json!({ "low": low }))
}

// -- Filaments ----------------------------------------------------------------------

/// `GET /api/inventory/catalog`: the filaments whose colours are known by
/// name, to pick from.
async fn catalog() -> Json<Value> {
    Json(json!(inventory::catalog()))
}

#[derive(Deserialize, Default)]
struct FilamentBody {
    brand: Option<String>,
    name: Option<String>,
    material: Option<String>,
    color_name: Option<String>,
    color: Option<String>,
    filament_id: Option<String>,
    net_g: Option<f64>,
    supplier: Option<String>,
    url: Option<String>,
    sku: Option<String>,
    #[serde(default, deserialize_with = "given")]
    price: Option<Option<f64>>,
    reorder: Option<bool>,
    archived: Option<bool>,
    /// Supplier, price and grams for every colour of it.
    #[serde(default)]
    all_colors: bool,
}

/// Tells `null` (clear it) from not given.
fn given<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

fn is_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn apply_filament(mut f: Filament, b: &FilamentBody) -> Result<Filament, ApiError> {
    let set = |field: &mut String, value: &Option<String>, max: usize| {
        if let Some(v) = value {
            *field = text(v, max);
        }
    };
    set(&mut f.brand, &b.brand, 60);
    set(&mut f.name, &b.name, 80);
    set(&mut f.material, &b.material, 32);
    set(&mut f.color_name, &b.color_name, 60);
    set(&mut f.color, &b.color, 9);
    set(&mut f.filament_id, &b.filament_id, 32);
    set(&mut f.supplier, &b.supplier, 80);
    set(&mut f.url, &b.url, 1000);
    set(&mut f.sku, &b.sku, 60);
    f.color = f.color.to_ascii_uppercase();
    f.net_g = b.net_g.unwrap_or(f.net_g);
    f.price = b.price.unwrap_or(f.price);
    f.reorder = b.reorder.unwrap_or(f.reorder);
    f.archived = b.archived.unwrap_or(f.archived);
    if f.name.is_empty() || f.material.is_empty() {
        return Err(bad("a filament needs a name and a material"));
    }
    if !f.color.is_empty() && !is_color(&f.color) {
        return Err(bad("color: #RRGGBB"));
    }
    if !(1.0..=25_000.0).contains(&f.net_g) {
        return Err(bad("net_g: 1 to 25000 grams on a full spool"));
    }
    if f.price.is_some_and(|p| !(0.0..=100_000.0).contains(&p)) {
        return Err(bad("price: 0 to 100000"));
    }
    if !(f.url.is_empty() || f.url.starts_with("https://") || f.url.starts_with("http://")) {
        return Err(bad("url: a link starts with https://"));
    }
    Ok(f)
}

fn blank_filament() -> Filament {
    Filament {
        id: uuid::Uuid::new_v4().to_string(),
        brand: String::new(),
        name: String::new(),
        material: String::new(),
        color_name: String::new(),
        color: String::new(),
        filament_id: String::new(),
        net_g: 1000.0,
        supplier: String::new(),
        url: String::new(),
        sku: String::new(),
        price: None,
        reorder: true,
        archived: false,
    }
}

fn same_filament(a: &Filament, b: &Filament) -> bool {
    let eq = |x: &str, y: &str| x.eq_ignore_ascii_case(y);
    eq(&a.brand, &b.brand) && eq(&a.name, &b.name) && eq(&a.color, &b.color) && eq(&a.color_name, &b.color_name)
}

async fn create_filament(State(state): App, Extension(CurrentUser(user)): Me, Json(body): Json<FilamentBody>) -> Result<(StatusCode, Json<Value>), ApiError> {
    runs_any(&state.db, &user)?;
    let f = apply_filament(blank_filament(), &body)?;
    if state.db.list_filaments().iter().any(|x| same_filament(x, &f)) {
        return Err(conflict("that filament is already on the list"));
    }
    state.db.save_filament(&f);
    Ok((StatusCode::CREATED, Json(json!(f))))
}

async fn update_filament(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<String>, Json(body): Json<FilamentBody>) -> Reply {
    runs_any(&state.db, &user)?;
    let old = filament(&state.db, &id)?;
    let f = apply_filament(old.clone(), &body)?;
    state.db.save_filament(&f);
    if body.all_colors {
        let family = |x: &Filament| x.id != f.id && x.brand == old.brand && x.name == old.name;
        for x in state.db.list_filaments().into_iter().filter(family) {
            state.db.save_filament(&Filament {
                supplier: f.supplier.clone(),
                price: f.price,
                net_g: f.net_g,
                ..x
            });
        }
    }
    Ok(Json(json!(f)))
}

// -- Stocks -------------------------------------------------------------------------

#[derive(Deserialize)]
struct StockBody {
    name: Option<String>,
    manager_ids: Option<Vec<String>>,
    printer_ids: Option<Vec<String>>,
    #[serde(default)]
    is_default: bool,
}

fn save_stock(state: &AppState, user: &User, id: &str, body: StockBody, old: Option<Stock>) -> Result<(), ApiError> {
    let db = &state.db;
    let name = body.name.as_deref().map(|n| text(n, 60)).or_else(|| old.as_ref().map(|s| s.name.clone())).unwrap_or_default();
    if name.is_empty() {
        return Err(bad("a stock needs a name"));
    }
    let managers = body
        .manager_ids
        .unwrap_or_else(|| old.iter().flat_map(|s| s.managers.iter().map(|(id, _)| id.clone())).collect());
    for u in &managers {
        match db.get_user(u) {
            Some(u) if u.kind == "full" => {}
            Some(_) => return Err(bad("guest accounts can't manage a stock")),
            None => return Err(bad(format!("no user {u}"))),
        }
    }
    let printers = body.printer_ids.unwrap_or_else(|| old.iter().flat_map(|s| s.printer_ids.clone()).collect());
    if let Some(p) = printers.iter().find(|p| db.get_printer(p).is_none()) {
        return Err(bad(format!("no printer {p}")));
    }
    db.save_stock(id, &name, &managers, &printers, body.is_default).map_err(conflict)?;
    let names: Vec<String> = managers.iter().filter_map(|u| db.get_user(u)).map(|u| u.username).collect();
    let action = if old.is_some() { "inventory.stock.update" } else { "inventory.stock.create" };
    audit::record(db, user, action, Target { kind: "stock", id, name: &name }, json!({"managers": names, "default": body.is_default}));
    Ok(())
}

async fn create_stock(State(state): App, Extension(CurrentUser(user)): Me, Json(body): Json<StockBody>) -> Result<(StatusCode, Json<Value>), ApiError> {
    auth::require(&user, Cap::InventoryManage)?;
    let id = uuid::Uuid::new_v4().to_string();
    save_stock(&state, &user, &id, body, None)?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

async fn update_stock(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<String>, Json(body): Json<StockBody>) -> Reply {
    auth::require(&user, Cap::InventoryManage)?;
    let old = run_stock(&state.db, &user, &id)?;
    save_stock(&state, &user, &id, body, Some(old))?;
    Ok(Json(json!({ "id": id })))
}

async fn delete_stock(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    auth::require(&user, Cap::InventoryManage)?;
    let old = run_stock(&state.db, &user, &id)?;
    state.db.delete_stock(&id).map_err(conflict)?;
    audit::record(&state.db, &user, "inventory.stock.delete", Target { kind: "stock", id: &id, name: &old.name }, json!({}));
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct RulesBody {
    lead_days: f64,
    cover_days: f64,
}

/// `PUT /api/inventory/settings`: when to warn, and how much to order.
async fn set_rules(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<RulesBody>) -> Reply {
    auth::require(&user, Cap::InventoryManage)?;
    if [b.lead_days, b.cover_days].iter().any(|d| !(1.0..=365.0).contains(d)) {
        return Err(bad("days: 1 to 365"));
    }
    state.db.set_setting("stock_lead_days", Some(&b.lead_days.to_string()));
    state.db.set_setting("stock_cover_days", Some(&b.cover_days.to_string()));
    Ok(Json(json!({"lead_days": b.lead_days, "cover_days": b.cover_days})))
}

// -- The shelf ----------------------------------------------------------------------

#[derive(Deserialize)]
struct Count {
    /// A filament on the list, or one from the catalogue by its profile id
    /// and colour (put on the list now).
    filament_id: Option<String>,
    catalog: Option<CatalogKey>,
    unopened: i64,
}

#[derive(Deserialize)]
struct CatalogKey {
    filament_id: String,
    color: String,
}

#[derive(Deserialize)]
struct CountsBody {
    stock_id: String,
    counts: Vec<Count>,
}

/// The filament on our list for a catalogue entry; put there if it isn't.
fn from_catalog(db: &Db, key: &CatalogKey) -> Result<Filament, ApiError> {
    let known = db.list_filaments();
    let ours = |f: &&Filament| f.filament_id == key.filament_id && f.color.eq_ignore_ascii_case(&key.color);
    if let Some(f) = known.iter().find(ours) {
        return Ok(f.clone());
    }
    let entry = inventory::catalog()
        .iter()
        .find(|c| c.filament_id == key.filament_id && c.color.eq_ignore_ascii_case(&key.color))
        .ok_or_else(|| missing("filament in the catalogue"))?;
    let family = known.iter().find(|f| f.filament_id == key.filament_id);
    let f = Filament {
        brand: entry.brand.clone(),
        name: entry.name.clone(),
        // As the printers name it, once one of them has.
        material: family.map(|f| f.material.clone()).unwrap_or_else(|| entry.material.clone()),
        color_name: entry.color_name.clone(),
        color: entry.color.clone(),
        filament_id: entry.filament_id.clone(),
        sku: entry.code.clone(),
        net_g: family.map(|f| f.net_g).unwrap_or(1000.0),
        supplier: family.map(|f| f.supplier.clone()).unwrap_or_default(),
        price: family.and_then(|f| f.price),
        ..blank_filament()
    };
    db.save_filament(&f);
    Ok(f)
}

/// `PUT /api/inventory/counts`: how many unopened spools are on the shelf.
/// Numbered ones aren't counted here.
async fn set_counts(State(state): App, Extension(CurrentUser(user)): Me, Json(body): Json<CountsBody>) -> Reply {
    let stock = run_stock(&state.db, &user, &body.stock_id)?;
    for c in &body.counts {
        spool_count(c.unopened)?;
    }
    for c in &body.counts {
        let f = match (&c.filament_id, &c.catalog) {
            (Some(id), _) => filament(&state.db, id)?,
            // Nothing to put on the list for "none".
            (None, Some(_)) if c.unopened == 0 => continue,
            (None, Some(key)) => from_catalog(&state.db, key)?,
            (None, None) => return Err(bad("each count needs a filament_id or a catalog entry")),
        };
        state.db.count_unopened(&stock.id, &f.id, c.unopened, by(&user));
    }
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct ReceiveBody {
    stock_id: String,
    filament_id: String,
    spools: i64,
    /// Give each one a number, for a label.
    #[serde(default)]
    labelled: bool,
}

/// `POST /api/inventory/receive`: new unopened spools, however they came.
async fn receive(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<ReceiveBody>) -> Reply {
    let stock = run_stock(&state.db, &user, &b.stock_id)?;
    let f = filament(&state.db, &b.filament_id)?;
    if spool_count(b.spools)? == 0 {
        return Err(bad("how many spools?"));
    }
    let ids = state.db.receive_spools(&stock.id, &f.id, b.spools, b.labelled, by(&user));
    Ok(Json(json!({ "spool_ids": ids })))
}

#[derive(Deserialize)]
struct MoveBody {
    from: String,
    to: String,
    filament_id: String,
    spools: i64,
}

/// `POST /api/inventory/move`: counted spools to another stock.
async fn move_unopened(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<MoveBody>) -> Reply {
    let from = run_stock(&state.db, &user, &b.from)?;
    let to = state.db.list_stocks().into_iter().find(|s| s.id == b.to && s.id != from.id).ok_or_else(|| missing("other stock"))?;
    let f = filament(&state.db, &b.filament_id)?;
    if spool_count(b.spools)? == 0 {
        return Err(bad("how many spools?"));
    }
    state.db.move_unopened(&from.id, &to.id, &f.id, b.spools, by(&user)).map_err(conflict)?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct LevelBody {
    stock_id: String,
    filament_id: String,
    min_spools: Option<f64>,
    target_spools: Option<f64>,
}

/// `PUT /api/inventory/levels`: the minimum to warn under, and how far to
/// fill up.
async fn set_level(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<LevelBody>) -> Reply {
    let stock = run_stock(&state.db, &user, &b.stock_id)?;
    let f = filament(&state.db, &b.filament_id)?;
    if [b.min_spools, b.target_spools].into_iter().flatten().any(|n| !(0.0..=MAX_SPOOLS as f64).contains(&n)) {
        return Err(bad(format!("spools: 0 to {MAX_SPOOLS}")));
    }
    if let (Some(min), Some(target)) = (b.min_spools, b.target_spools) {
        if target < min {
            return Err(bad("the target can't be under the minimum"));
        }
    }
    state.db.set_stock_level(&stock.id, &f.id, b.min_spools, b.target_spools);
    Ok(Json(json!({"ok": true})))
}

// -- Spools -------------------------------------------------------------------------

fn spool_json(state: &AppState, s: &Spool) -> Value {
    let mut v = json!(s);
    v["tagged"] = json!(s.tag.is_some());
    v["printer_name"] = json!(s.printer_id.as_deref().and_then(|p| state.db.get_printer(p)).map(|p| p.name));
    v
}

#[derive(Deserialize)]
struct SpoolQuery {
    state: Option<String>,
}

/// `GET /api/inventory/spools?state=open|sealed|empty`: the spools with a
/// number; without `state`, those not used up.
async fn list_spools(State(state): App, Query(q): Query<SpoolQuery>) -> Reply {
    let states: Vec<&str> = match q.state.as_deref() {
        None => vec!["open", "sealed"],
        Some(s @ ("open" | "sealed" | "empty")) => vec![s],
        Some(_) => return Err(bad("state: open | sealed | empty")),
    };
    Ok(Json(json!(state.db.list_spools(&states).iter().map(|s| spool_json(&state, s)).collect::<Vec<_>>())))
}

/// Ledger entries as `user` may see them: whose print it was is the
/// print's business (`library.view_all`, or it's theirs).
fn log_json(user: &User, entries: Vec<crate::db::LogEntry>) -> Vec<Value> {
    let all = auth::can(user, Cap::LibraryViewAll);
    entries
        .into_iter()
        .map(|mut e| {
            if !all && e.print_user.as_deref() != Some(user.id.as_str()) {
                e.print_id = None;
                e.print_name = None;
            }
            json!(e)
        })
        .collect()
}

async fn get_spool(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>) -> Reply {
    let s = spool(&state.db, id)?;
    let managed = inventory::managed_stocks(&state.db, &user);
    let mut v = spool_json(&state, &s);
    v["log"] = json!(log_json(&user, state.db.spool_log(Some(id), None, 500)));
    v["can_manage"] = json!(managed.contains(&s.stock_id));
    Ok(Json(v))
}

#[derive(Deserialize)]
struct SpoolBody {
    remaining_g: Option<f64>,
    stock_id: Option<String>,
    filament_id: Option<String>,
    place: Option<String>,
    note: Option<String>,
    /// Used up, or thrown away.
    #[serde(default)]
    gone: bool,
}

async fn update_spool(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>, Json(b): Json<SpoolBody>) -> Reply {
    let db = &state.db;
    let s = spool(db, id)?;
    run_stock(db, &user, &s.stock_id)?;
    if b.gone && s.tag.is_some() && s.slot.is_some() {
        return Err(conflict("take it out of the printer first"));
    }
    if let Some(g) = b.remaining_g {
        if s.reading_g.is_some() && s.slot.is_some() {
            return Err(conflict("its printer reads what's left from its tag; weigh it once it's out"));
        }
        if !(0.0..=s.net_g * 1.2).contains(&g) {
            return Err(bad(format!("remaining_g: 0 to {:.0}, without the empty spool's own weight", s.net_g * 1.2)));
        }
    }
    let to_stock = match &b.stock_id {
        Some(to) => db.list_stocks().into_iter().find(|x| x.id == *to).ok_or_else(|| missing("stock"))?.id,
        None => s.stock_id.clone(),
    };
    let to_filament = match &b.filament_id {
        Some(f) => filament(db, f)?.id,
        None => s.filament_id.clone(),
    };
    if b.place.is_some() || b.note.is_some() {
        let place = b.place.as_deref().map(|p| text(p, 80)).unwrap_or_else(|| s.place.clone());
        let note = b.note.as_deref().map(|n| text(n, 300)).unwrap_or_else(|| s.note.clone());
        db.describe_spool(id, &place, &note);
    }
    if let Some(g) = b.remaining_g {
        db.set_remaining(id, g, "weigh", by(&user));
    }
    db.move_spool(id, &to_stock, &to_filament, by(&user));
    if b.gone {
        db.discard_spool(id, by(&user));
    }
    if let Some(p) = &s.printer_id {
        state.printers.notify(p);
    }
    Ok(Json(spool_json(&state, &spool(db, id)?)))
}

/// May the caller say what's in this printer's trays?
fn may_load(state: &AppState, user: &User, printer_id: &str) -> Result<crate::db::Printer, ApiError> {
    let printer = state.db.get_printer(printer_id).ok_or_else(|| missing("printer"))?;
    let (tree, viewer) = crate::groups_api::context(state, user);
    if auth::can(user, Cap::InventoryManage)
        || crate::equipment::may_set(state, &crate::equipment::editors(state), &tree, &viewer, &printer)
    {
        Ok(printer)
    } else {
        Err(api_err(StatusCode::FORBIDDEN, format!("you can't change the spools on {}; ask its operators", printer.name)))
    }
}

#[derive(Deserialize)]
struct LoadBody {
    printer_id: String,
    /// The printer's only holder when not given.
    slot: Option<i64>,
    /// A spool with a number...
    spool_id: Option<i64>,
    /// ...or one without: of this filament (a tagged tray says its own),
    filament_id: Option<String>,
    /// from this stock (the printer's own when not given),
    stock_id: Option<String>,
    /// one of its counted unopened ones, or one nobody had counted,
    #[serde(default)]
    from_unopened: bool,
    /// with this much on it (a full spool when not given).
    remaining_g: Option<f64>,
}

/// `POST /api/inventory/load`: say which spool is in a tray.
async fn load(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<LoadBody>) -> Reply {
    let db = &state.db;
    let printer = may_load(&state, &user, &b.printer_id)?;
    let slot = b.slot.unwrap_or(HOLDER);
    let status = state.printers.status(&printer.id);
    let tray = status.as_ref().and_then(|s| s.ams.iter().flat_map(|u| &u.trays).chain(&s.external).find(|t| t.slot == slot)).cloned();
    let outside = tray.as_ref().is_some_and(|t| t.unit.is_none()) || (tray.is_none() && slot == HOLDER);
    if !outside && tray.as_ref().is_none_or(|t| t.material.is_none()) {
        return Err(conflict(format!("{} says that slot is empty", printer.name)));
    }
    let tag = tray.as_ref().and_then(|t| t.tag.clone());
    let key = tray.as_ref().map(inventory::tray_key).unwrap_or_default();
    let read = tray.as_ref().filter(|t| t.tag.is_some()).and_then(|t| t.remain_g).map(|g| g as f64);
    if let Some(known) = tag.as_deref().and_then(|t| db.spool_by_tag(t)).filter(|s| Some(s.id) != b.spool_id) {
        return Err(conflict(format!("that's spool {}: its tag says so", known.id)));
    }

    let id = match b.spool_id {
        Some(id) => {
            let s = spool(db, id)?;
            if s.state == "empty" {
                return Err(conflict(format!("spool {id} is marked as used up; say what's left on it first")));
            }
            if s.tag.is_some() && s.tag != tag {
                return Err(conflict(format!("spool {id} has an RFID tag, and it isn't the one in that slot")));
            }
            id
        }
        None => {
            let f = match (&b.filament_id, &tray) {
                (Some(id), _) => filament(db, id)?,
                (None, Some(t)) if t.material.is_some() => inventory::filament_of(db, t),
                _ => return Err(bad("which filament is it?")),
            };
            let stock = match &b.stock_id {
                Some(s) => db.list_stocks().into_iter().find(|x| x.id == *s).ok_or_else(|| missing("stock"))?.id,
                None => inventory::stock_order(db, &printer.id).remove(0),
            };
            let left = read.or(b.remaining_g).unwrap_or(f.net_g);
            if !(0.0..=f.net_g * 1.2).contains(&left) {
                return Err(bad(format!("remaining_g: 0 to {:.0}, without the empty spool's own weight", f.net_g * 1.2)));
            }
            let new = NewSpool {
                filament_id: &f.id,
                stock_id: &stock,
                state: "open",
                net_g: f.net_g,
                remaining_g: left,
                tag: tag.as_deref(),
            };
            db.add_spool(&new, b.from_unopened, by(&user)).ok_or_else(|| conflict("there are no unopened ones left there"))?
        }
    };
    if let Some(old) = db.spools_in(&printer.id).into_iter().find(|s| s.slot == Some(slot) && s.id != id) {
        db.unload_spool(old.id, inventory::empty_g(old.net_g));
    }
    db.load_spool(id, &printer.id, slot, &key, tag.as_deref());
    if let Some(g) = read {
        db.note_reading(id, g);
        db.set_remaining(id, g, "reading", By::default());
    }
    state.printers.notify(&printer.id);
    Ok(Json(spool_json(&state, &spool(db, id)?)))
}

/// `POST /api/inventory/spools/{id}/unload`: it isn't in that tray.
async fn unload(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>) -> Reply {
    let db = &state.db;
    let s = spool(db, id)?;
    let Some(printer) = &s.printer_id else { return Err(conflict("it isn't in a printer")) };
    may_load(&state, &user, printer)?;
    if s.tag.is_some() {
        return Err(conflict("its printer reads its tag: it's out when the printer says so"));
    }
    db.unload_spool(id, inventory::empty_g(s.net_g));
    state.printers.notify(printer);
    Ok(Json(spool_json(&state, &spool(db, id)?)))
}

#[derive(Deserialize)]
struct UsageQuery {
    days: Option<i64>,
}

/// `GET /api/inventory/usage?days=`: what was used, newest first, for the
/// page to add up by the viewer's own days.
async fn usage(State(state): App, Extension(CurrentUser(user)): Me, Query(q): Query<UsageQuery>) -> Json<Value> {
    let days = q.days.unwrap_or(90).clamp(1, 730);
    Json(json!({"days": days, "entries": log_json(&user, state.db.spool_log(None, Some(days), 20_000))}))
}

// -- Orders -------------------------------------------------------------------------

fn run_order(db: &Db, user: &User, id: i64) -> Result<Order, ApiError> {
    let order = db.get_order(id).ok_or_else(|| missing("order"))?;
    run_stock(db, user, &order.stock_id)?;
    Ok(order)
}

/// `GET /api/inventory/orders`: the orders of the stocks the caller runs.
async fn list_orders(State(state): App, Extension(CurrentUser(user)): Me) -> Json<Value> {
    let managed = inventory::managed_stocks(&state.db, &user);
    Json(json!(state.db.list_orders().into_iter().filter(|o| managed.contains(&o.stock_id)).collect::<Vec<_>>()))
}

async fn get_order(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>) -> Reply {
    Ok(Json(json!(run_order(&state.db, &user, id)?)))
}

#[derive(Deserialize)]
struct LineBody {
    filament_id: String,
    spools: i64,
    price: Option<f64>,
}

fn lines_of(db: &Db, lines: &[LineBody]) -> Result<Vec<(String, i64, Option<f64>)>, ApiError> {
    lines
        .iter()
        .map(|l| {
            let f = filament(db, &l.filament_id)?;
            if spool_count(l.spools)? == 0 {
                return Err(bad("each line needs at least one spool"));
            }
            if l.price.is_some_and(|p| !(0.0..=100_000.0).contains(&p)) {
                return Err(bad("price: 0 to 100000"));
            }
            Ok((f.id, l.spools, l.price))
        })
        .collect()
}

#[derive(Deserialize)]
struct NewOrder {
    stock_id: String,
    #[serde(default)]
    supplier: String,
    lines: Vec<LineBody>,
}

async fn create_order(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<NewOrder>) -> Result<(StatusCode, Json<Value>), ApiError> {
    let stock = run_stock(&state.db, &user, &b.stock_id)?;
    let lines = lines_of(&state.db, &b.lines)?;
    let id = state.db.add_order(&stock.id, &text(&b.supplier, 80), &lines, Some(&user.username));
    Ok((StatusCode::CREATED, Json(json!(state.db.get_order(id)))))
}

#[derive(Deserialize)]
struct PrepareBody {
    stock_id: String,
}

/// `POST /api/inventory/orders/prepare`: a draft per supplier for all that's
/// low in a stock and isn't on a draft yet.
async fn prepare_orders(State(state): App, Extension(CurrentUser(user)): Me, Json(b): Json<PrepareBody>) -> Reply {
    let db = &state.db;
    let stock = run_stock(db, &user, &b.stock_id)?;
    let drafts: Vec<Order> = db.list_orders().into_iter().filter(|o| o.stock_id == stock.id && o.status == "draft").collect();
    let drafted = |f: &str| drafts.iter().any(|o| o.lines.iter().any(|l| l.filament_id == f));
    let mut suppliers: BTreeMap<String, Vec<(String, i64, Option<f64>)>> = BTreeMap::new();
    for (h, f, l) in levels(db) {
        if h.stock_id == stock.id && l.order_spools > 0 && !drafted(&f.id) {
            suppliers.entry(f.supplier.clone()).or_default().push((f.id, l.order_spools, f.price));
        }
    }
    let made: Vec<i64> = suppliers.iter().map(|(s, lines)| db.add_order(&stock.id, s, lines, Some(&user.username))).collect();
    Ok(Json(json!({ "order_ids": made })))
}

#[derive(Deserialize)]
struct OrderBody {
    supplier: Option<String>,
    note: Option<String>,
    lines: Option<Vec<LineBody>>,
    /// draft | ordered | cancelled, or `received` to close an order whose
    /// last spools aren't coming.
    status: Option<String>,
}

async fn update_order(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>, Json(b): Json<OrderBody>) -> Reply {
    let db = &state.db;
    let order = run_order(db, &user, id)?;
    let edits = b.supplier.is_some() || b.lines.is_some();
    if edits && order.status != "draft" {
        return Err(conflict("only a draft can be changed"));
    }
    let lines = b.lines.as_deref().map(|l| lines_of(db, l)).transpose()?;
    if let Some(to) = b.status.as_deref() {
        let arrived = order.lines.iter().any(|l| l.received > 0);
        let empty = lines.as_ref().map(|l| l.is_empty()).unwrap_or(order.lines.is_empty());
        match (order.status.as_str(), to) {
            ("draft", "ordered") if empty => return Err(conflict("there's nothing on this order")),
            ("draft", "ordered" | "cancelled") | ("cancelled", "draft") => {}
            ("ordered", "draft" | "cancelled") if !arrived => {}
            ("ordered", "draft" | "cancelled") => return Err(conflict("some of it has arrived; close it instead")),
            ("ordered", "received") if arrived => {}
            (from, to) => return Err(conflict(format!("an order that's {from} can't become {to}"))),
        }
    }
    if edits || b.note.is_some() {
        let supplier = b.supplier.as_deref().map(|s| text(s, 80)).unwrap_or(order.supplier);
        let note = b.note.as_deref().map(|n| text(n, 1000)).unwrap_or(order.note);
        db.edit_order(id, &supplier, &note, lines.as_deref());
    }
    if let Some(to) = b.status.as_deref() {
        db.set_order_status(id, to, Some(&user.username));
        let name = format!("order {id}");
        audit::record(db, &user, "inventory.order.status", Target { kind: "filament_order", id: &id.to_string(), name: &name }, json!({"to": to}));
    }
    Ok(Json(json!(db.get_order(id))))
}

async fn delete_order(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>) -> Result<StatusCode, ApiError> {
    let order = run_order(&state.db, &user, id)?;
    if !matches!(order.status.as_str(), "draft" | "cancelled") {
        return Err(conflict("only a draft or a cancelled order can be deleted"));
    }
    state.db.delete_order(id);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Arrival {
    line_id: i64,
    spools: i64,
    #[serde(default)]
    labelled: bool,
}

#[derive(Deserialize)]
struct ArrivalBody {
    lines: Vec<Arrival>,
}

/// `POST /api/inventory/orders/{id}/receive`: what arrived, into the stock.
async fn receive_order(State(state): App, Extension(CurrentUser(user)): Me, Path(id): Path<i64>, Json(b): Json<ArrivalBody>) -> Reply {
    let db = &state.db;
    let order = run_order(db, &user, id)?;
    if order.status != "ordered" {
        return Err(conflict("mark it as ordered first"));
    }
    let mut arrived: Vec<(i64, i64, bool)> = Vec::new();
    for a in &b.lines {
        let line = order.lines.iter().find(|l| l.id == a.line_id).ok_or_else(|| missing("line on this order"))?;
        if arrived.iter().any(|(id, ..)| *id == line.id) {
            return Err(bad("each line once"));
        }
        let left = line.spools - line.received;
        if a.spools < 0 || a.spools > left {
            return Err(bad(format!("{left} of those are still to come")));
        }
        if a.spools > 0 {
            arrived.push((line.id, a.spools, a.labelled));
        }
    }
    if arrived.is_empty() {
        return Err(bad("nothing arrived?"));
    }
    let ids = db.receive_order(&order, &arrived, by(&user));
    Ok(Json(json!({"order": db.get_order(id), "spool_ids": ids})))
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/inventory", get(overview))
        .route("/api/inventory/alerts", get(alerts))
        .route("/api/inventory/catalog", get(catalog))
        .route("/api/inventory/settings", put(set_rules))
        .route("/api/inventory/filaments", post(create_filament))
        .route("/api/inventory/filaments/{id}", axum::routing::patch(update_filament))
        .route("/api/inventory/stocks", post(create_stock))
        .route("/api/inventory/stocks/{id}", axum::routing::patch(update_stock).delete(delete_stock))
        .route("/api/inventory/counts", put(set_counts))
        .route("/api/inventory/receive", post(receive))
        .route("/api/inventory/move", post(move_unopened))
        .route("/api/inventory/levels", put(set_level))
        .route("/api/inventory/spools", get(list_spools))
        .route("/api/inventory/spools/{id}", get(get_spool).patch(update_spool))
        .route("/api/inventory/spools/{id}/unload", post(unload))
        .route("/api/inventory/load", post(load))
        .route("/api/inventory/usage", get(usage))
        .route("/api/inventory/orders", get(list_orders).post(create_order))
        .route("/api/inventory/orders/prepare", post(prepare_orders))
        .route("/api/inventory/orders/{id}", get(get_order).patch(update_order).delete(delete_order))
        .route("/api/inventory/orders/{id}/receive", post(receive_order))
}
