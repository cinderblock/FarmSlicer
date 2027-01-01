# Code map

What each part of FarmSlicer is and how the parts fit together. The short
version, and how to build and run it, is in [CLAUDE.md](../CLAUDE.md).

Rules and traps are not here. They sit beside the code they are about, in
[src](../src/CLAUDE.md), [web](../web/CLAUDE.md), [cxx](../cxx/CLAUDE.md),
[wasm](../wasm/CLAUDE.md) and [tests](../tests/CLAUDE.md). A change that adds,
moves or removes a module updates its entry here in the same commit.

## Crates

- `crates/core` (`farmslicer-core`) — what FarmSlicer knows without a server
  around it: no network, no database, no clock. Profiles, packages, the
  G-code check, printers' protocols and status (`printer/`), and which
  printer and trays suit a plate. The server names its modules as its own
  (`crate::gcode`, `crate::package`, ...: `src/main.rs`)
- `crates/core/src/job.rs` — `Job`, `JobInputs` (what it was made from), and
  the config that makes (`job_config`: profiles, overrides, plate type,
  colours, the nozzle plan)
- `crates/core/src/matching.rs` — a plate against a printer: `incompatibility`
  (package format per protocol, model, nozzle), the AMS mapping
  (`suggest_mapping`, `explain_mapping`, `check_mapping`), specialty trays,
  the names a print goes by
- `crates/demo` — the same for the public demo, as WebAssembly: one function,
  JSON in and out, called by the demo's service worker (`web/demo/README.md`)
- the server (`src/`) — everything else

## Server core

- `src/main.rs` — entry point: db, progress sink, slicer, profile store, server
- `src/server.rs` — HTTP router, API handlers, job pipeline (`run_slice` in
  `spawn_blocking`, one slice at a time behind the slicer mutex), browser-job
  endpoints, COOP/COEP headers
- `src/db.rs` — SQLite (printers, jobs, slices, custom_profiles), WAL, additive
  migrations. A job's source models are `job_models` (several, in order;
  `path` '' = kept in the user's browser, found again by `sha256`); what
  it was made from is `jobs.inputs_json` (`job::JobInputs`: machine,
  process, filaments, plate type, printer, routing, group, source), what
  the Slice page proposed `proposed_json`, its plates `plate_json`.
  `delete_job` returns the files to remove (slices rows go too; prints and
  incidents keep their history)
- `crates/core/src/profiles.rs` — OrcaSlicer profile loading, `inherits` resolution,
  merge. `resolve_config(machine, process, &[filaments])` is
  `PresetBundle::full_fff_config` without applied extruders: filament list
  keys concatenate per filament, `FILAMENT_VARIANT_KEYS` (libslic3r's
  `filament_options_with_variant`) get one entry per nozzle variant,
  `filament_self_index` says whose, missing flags take libslic3r's default
  (never a neighbour's `filament_is_support`), several filaments get a
  colour each. `filament_info` (cached): material, support, soluble, the
  printers' name ("PLA-S")
- `src/config_policy.rs` — overrides/custom profiles: members get the
  settings-schema keys only (no G-code keys), nobody gets `post_process`
- `crates/core/src/placement.rs` — `Placement` (a row-major rotation applied to the
  model as loaded, plus the XY offset of its bounding-box centre from the
  bed centre), `PlateLayout` (one plate: parts by model index, copies
  allowed) and `JobPlates` (the job's `plates`, `{"plates": [...]}`; a bare
  plate reads as one; a job's only part may be unplaced = centred).
  Checked on `POST /api/jobs`, stored as `jobs.plate_json` (`placement_json`
  on older jobs; `job::job_plates` reads every shape) and handed to both
  engines (`ModelInput.plates`: each copy's plate). Several plates always
  get a package (`slice_options`, `browser_slice_options`), and a browser
  result for them is refused without it. The wasm engine stages models 1..
  with `fs_stage_model` and takes the plates in `fs_set_options`;
  `fs_version` reports `placement`, `plate` and `plates`, and the worker
  refuses what an older engine would ignore
- `src/slicer.rs` — cxx bridge: `Slicer::slice(job_id, &models, config_json,
  out, options)` (`ModelInput`: path, name, per copy a rotation and offset);
  `extern "Rust"` `slice_progress` / `slice_cancelled`
- `src/progress.rs` — process-wide progress sink + cancellation flags (libslic3r
  calls back without user data, so jobs are looked up by id)
- The live view (`plans/live-slice-preview.md`): `cxx/live_geometry.{hpp,cpp}`
  copies each object step (outlines = `lslices`, walls, infill after
  ironing, supports) out of libslic3r at the first status callback after it
  is DONE (the next step's start, before its parallel work; also after
  `process()`), within a point budget, as binary frames (`Callbacks::geometry`).
  Server: `slicer::slice_geometry` → `src/live.rs` (in memory per job,
  `GET /api/jobs/{id}/live`); wasm: `Module.fsLive` → worker `live`
  messages. Web: `preview/liveSlice.ts` (decode, merge into a `ParsedGcode`,
  unit-tested), `preview/useLiveSlice.ts`, `preview/LiveSlicePreview.tsx`
  (SliceResult and the Job page while slicing; G-code export's "layer N"
  sweeps it with the ghost)
- `src/preview_api.rs` — `GET /api/jobs/{id}/gcode?plate=N` for the preview:
  the plain G-code, else plate N of the `.gcode.3mf` (zipcheck first),
  streamed from a blocking task through a channel; with gzip accepted, a
  deflated plate goes out as the archive's own deflate stream in a gzip
  frame (CRC and size from the zip directory), plain files are gzipped on
  the fly; `X-Gcode-Bytes` = uncompressed size
- `src/query.rs` — `flag`: `?x=1` query booleans
- `src/cost.rs` — filament cost estimates (site setting `filament_prices`)
- `src/overlay.rs` — thumbnail label (inherited group setting
  `thumbnail_label`, `{key}`/`{group}` template) and per-group logos
  (`data/logos/<group>.png`); `resources/fonts/` — the label font (OFL)
- `src/reports_api.rs` — `GET /api/reports/defaults` (admins): proposed vs
  made-with per setting (`web/src/pages/Reports.tsx`)
- `src/feedback.rs` — feedback policy: kinds, statuses, size caps,
  per-account token buckets (a static, not in `AppState`), the fingerprint
  (source + normalised message + normalised first stack frame; unit-tested),
  and `slice_failed` (the one-line hook in `run_slice` and `fail_job`).
  `src/feedback_api.rs` — `/api/feedback*` (manual reports, error batches,
  list/counts/detail, admin triage). `src/db/feedback.rs` — storage, a
  submodule of db.rs: one `feedback` table for manual and automatic
  reports (automatic: one row per fingerprint with a count) plus
  `feedback_occurrences` (a row per account and app version, 25 kept).
  Non-admins see their own reports and only their own occurrences of
  errors. Plan: `plans/feedback.md`

## Printers

- `src/printer/` — vendor-neutral printers: `mod.rs` (`Protocol` = the
  `printers.protocol` values, `Capabilities` the UI gates controls on,
  connection-field descriptions, `Command`), `status.rs` (`PrinterStatus`
  with the normalized `state` vocabulary: IDLE PREPARE RUNNING PAUSE FINISH
  FAILED CANCELLED SLICING; `job_key`/`job_file` identify the job),
  `hub.rs` (`PrinterHub`: one link per printer, `sync()` after any printer
  change, enum dispatch to driver handles, status board + broadcast),
  `http.rs` (shared reqwest client, base URLs from addresses), `tls.rs`
  (accept printers' self-signed / Bambu-CA certs, ring provider)
- Drivers (each a `link.rs` task + `status.rs` + send/pictures/camera in
  `mod.rs`; references in `plans/printer-drivers/*.md`):
  - `src/bambu/` — MQTT/TLS (`link.rs`: request/response by `sequence_id`,
    delta reports merged in `status.rs`), `ftps.rs` (implicit FTPS; the data
    channel must resume the control channel's TLS session), `videos.rs`, `send.rs`
    (`project_file`, AMS mapping fields), `models.rs`, `hms.rs` (HMS
    codes' and `print_error`'s texts per device type = serial prefix,
    fetched from Bambu's server at run time like Bambu Studio does and kept
    in `data/bambu-hms/`, refreshed weekly; not shipped: the texts are
    Bambu's. Without one, the card shows the code and Bambu's help link)
  - `src/moonraker/` — Klipper: WebSocket JSON-RPC, objects subscribed and
    merged, HTTP upload then `printer.print.start` (refused while paused:
    Klipper would replace the job)
  - `src/octoprint/` — push socket (passive login) + REST; how a print ended
    comes from events (the file stays selected); select+print, never `start`
  - `src/prusalink/` — polled (no push), remembers the last job (FINISHED/
    STOPPED drop it), ATTENTION = waiting at the printer; no speed/heat/camera
  - `src/sdcp/` — Elegoo Centauri Carbon: WebSocket envelopes by RequestID,
    status asked for when quiet
- `src/camera/` — on-demand feeds, one upstream per printer: `bambu.rs`
  (RTSPS via `retina` behind a local TLS proxy → H.264 to the browser's
  WebCodecs; A1/P1 JPEG on port 6000), `mjpeg.rs` (MJPEG or snapshot
  polling: Klipper, OctoPrint, SDCP).
  `?mode=preview` (printer cards): key frames or JPEGs only, 0.1-2 fps by
  viewers and link speed (`camera::preview_fps`), priority changed over the
  socket; web: `components/CameraView.tsx`, `CameraModal.tsx`, `camera.ts`,
  `cameraPicture.ts` (each printer's picture shape, learned from its frames
  and kept in localStorage; boxes take it through CSS `--picture`, so there
  are no black bars).
  `still.rs`: one new picture for `GET /api/printers/{id}/snapshot` and the
  MCP tool, never from the backlog; H.264 key frames decoded with `openh264`
  (`plans/camera-snapshot.md`)
- `src/discovery/` — `ssdp.rs` (Bambu, shared port 2021), `mdns.rs`
  (`_moonraker._tcp`, `_octoprint._tcp`, `_prusalink._tcp`), `sdcp.rs`
  (`M99999` UDP broadcast)
- `src/printers_api.rs` — printer CRUD (admins), status + SSE events,
  `/api/printer-protocols`, cameras (live and snapshots)
- `src/equipment.rs` — what a printer has fitted (`plans/printer-equipment.md`):
  `run` writes a nozzle the printer reports (`PrinterStatus.nozzle_diameter`,
  normalised by `printer::status::nozzle_mm`: Bambu `device.nozzle.info` or
  `nozzle_diameter`, Klipper `configfile` settings, PrusaLink
  `/api/v1/info`; not OctoPrint, whose profile value is a default) to
  `printers.nozzle_diameter`; such a nozzle can't be set by hand (409).
  `may_set` gates `POST /api/printers/{id}/equipment` (plate/nozzle, the
  Slice page) and tray specialty overrides (`PUT`/`DELETE
  /api/printers/{id}/trays/{slot}/specialty`) by the site setting
  `equipment_editors` (operators | printers | managers); printer views carry
  `can_set_equipment` and `nozzle_reported`
- `crates/core/src/specialty.rs`, `src/specialty.rs` + `src/db/specialty.rs` — specialty spools
  (`plans/specialty-spools.md`): auto-detected from tray/profile metadata
  (Glow, Silk, Marble, Sparkle, Galaxy, Metal, Wood, Translucent, Aero,
  CF/GF-filled, plus Bambu `filament_id` codes; never support materials) and
  per-slot overrides in `tray_specialty` (`specialty=1` with optional note,
  or `specialty=0` bound to `spool_key` so swapping in a different specialty
  spool re-engages protection). Applied to every `PrinterStatus` via
  `AppState::printer_status` / `printer_statuses` and `status_events` (changes
  call `PrinterHub::notify` for immediate SSE updates). Excluded from every
  automatic path: `matching::suggest_mapping`, `queue::fit` / `dispatch` /
  `send-next`, `nozzles::plan` (for ordinary filaments), Slice defaults /
  retargeting / support-base candidates, and MCP (`list_printers` exposes
  loaded `trays` with `specialty` / `specialty_reason`, and `INSTRUCTIONS` /
  `queue_plates` document the rule). Explicit opt-in requires `ams_mapping`
  naming the slot plus `allow_specialty: true` (`matching::specialty_in_mapping`,
  409 with `specialty_slots` otherwise, not bypassed by
  `ignore_mapping_problems`; recorded on `prints.allow_specialty`)
- `src/inventory.rs` + `src/db/inventory.rs` + `src/inventory_api.rs` —
  filament inventory (`plans/filament-inventory.md`): stocks with their own
  managers, counted and numbered spools, a ledger (`spool_log`) of every
  change, refill orders. `run` follows spools from printer reports (RFID tag =
  identity, its reading corrects the ledger between prints; untagged trays
  hold the spool someone named until they change); `print_ended` (from
  `queue::print_ended`) takes a print's grams off its spools; `level` (pure,
  unit-tested) says what's low and how much to order; `apply_status` puts
  `spool` and an untagged spool's grams on each tray of a `PrinterStatus`.
  `inventory.manage` or being a stock's manager gates changes, prices and
  orders; `equipment::may_set` gates naming a tray's spool. Colour names come
  from OrcaSlicer's `BBL/filament/filaments_color_codes.json`
- `crates/core/src/nozzles.rs` — each filament's nozzle on dual-nozzle printers (pure,
  unit-tested): `filament_printable`, then what the target printers have
  loaded per side (`Tray.nozzle`), then the printer's `nozzle_priority`,
  keeping parts and supports apart. `job::job_config` builds every job's
  config (profiles, overrides, plate type, then the plan as a Manual
  `filament_map` unless the overrides name one; `jobs.nozzle_plan_json`);
  `POST /api/nozzle-plan` is the Slice page's preview of the same
  (`components/NozzlePlanView.tsx`). Plan: `plans/nozzle-choice.md`
- `src/farm_api.rs` — equipment reports, preheat/cooldown; print rules are
  `groups::PrintRules` (inherited `print_rules`, site setting default),
  checked in `prints_api::send_job` → `pending_approval` prints
- `src/printer_thumbs.rs` — job pictures for printer cards (the job's
  package, or from the printer: Bambu project over FTPS, Moonraker/OctoPrint
  thumbnails, PrusaLink `/thumb/l`, SDCP history image)
- `src/videos.rs` — videos printers keep of their prints (capability
  `recordings`; only Bambu so far), relayed on demand, never stored:
  `GET /api/prints/{id}/videos` finds them (`src/bambu/videos.rs`: by time,
  measured from the print's uploaded file, because the printers' clocks are
  hours to days off), `.../videos/{key}` serves one with byte ranges. A
  recording is many 250 MB MP4s: `src/mp4.rs` joins their indexes (`moov`)
  into one in front of their media data, so a range maps to a file and an
  FTP `REST` offset (`bambu/ftps.rs`). The printer misses seconds between
  pieces; `join` holds the last frame over them, so the video keeps real
  time (its end is the anchor: `printVideos.ts` `clockAt`). The printer's
  clock is set against `prints.uploaded_at`. While the print runs, the piece
  being written is left out and the indexes already read are kept for the
  next, longer version. Web: `components/PrintPlayer.tsx`, the Print
  page's one player: live camera (`CameraView`, mounted once and moved to
  the corner by CSS, so it never reconnects; its zoom and snapshot buttons
  only while it's the big picture) and recording on one
  `TimeBar.tsx`; where a click or key goes and clock ↔ video time are in
  `printVideos.ts` (pure, unit-tested). Layers printed over air are marked
  on the bar, and an ended print's recording opens at the first:
  `preview/unsupported.ts` finds them in the parsed G-code (a height map of
  the plate, so supports count and uploads work), `riskyPlaces` puts them in
  time by `print_layers`. Plan: `plans/print-videos.md`
- `src/db/layers.rs` — `print_layers`: when each layer of a print began
  (`printing::follow_layer`, kept 90 days), returned as `layers` by
  `/api/prints/{id}/videos`

## Packages and the G-code check

- `crates/core/src/package/` — what printers are sent: `bambu.rs` (`.gcode.3mf`
  plates, slice_info, `printer_model` from project_settings) and `gcode.rs`
  (plain G-code: model, nozzle, time, filaments, bed type and thumbnails
  from the slicer's comments). A project whose plates are for another
  make (`Plate::for_other_firmware`: a non-Bambu `printer_model`, no model
  id) goes to plain-G-code printers one plate at a time
  (`package::plate_gcode`, `matching::sent_as`) and is checked as other
  firmware. A job's time/filament are totals over its plates
  (`Package::total_*`)
- `crates/core/src/package/zipcheck.rs` — refuses ambiguous zips (duplicate names,
  hidden local entries) before anything reads a package
- `src/model_check.rs` — uploaded 3MF models: zipcheck, then the settings
  they carry per object and part (`model_settings.config`,
  `Slic3r_PE_model.config`) go through `config_policy` like overrides.
  slice_core loads 3MFs with `LoadStrategy::LoadModel` (without it every
  3MF failed: "the file is empty") and refuses a model naming a filament
  the job hasn't (`check_filaments`). The job's `colours` (one `#RRGGBB`
  or "" per filament) set `filament_colour`
- `crates/core/src/gcode/` — the G-code check: `lex.rs` (lines read like firmware;
  word-named commands (`SYNC T5`) only when the data names them; `lex_other`
  for other makes' dialects: Klipper extended commands and macros, text
  arguments), `check.rs` (simulation, findings, time planner;
  `Declared::other_firmware` = universal checks without Bambu's allowlist),
  `data.rs` + `data/*.json` (Bambu's allowlist: `orca.json`/`bambustudio.json`
  generated by `harvest.rs` from vendor profiles, `slicer.json` hand-written;
  `printers.json`: every other vendor's printers by `printer_model` and their
  materials), `template.rs`; `src/safety.rs` runs it on every package, stores
  `Plate.check`, re-checks stale results (fingerprint = checker + data +
  limits). Plan: `plans/gcode-safety.md`
- `src/incidents.rs` — the G-code incident log (`gcode_incidents`): custom
  G-code (uploads, overrides beyond the settings schema, anything the check
  held) that fails its check (`safety::check_job`), fails a print or makes
  the printer raise an error (`printing.rs`: send, `apply`, the sweep);
  deduplicated by key; `GET /api/gcode-incidents`, Users page

## Printing, queue and projects

- `src/printing.rs` — sending (what fits is `matching`): print rules,
  dispatch to the driver's send, and `track()` moving prints along from printer
  statuses (a print not yet seen running can only start); `src/prints_api.rs`
  — uploads, targets, send, prints, control
- `src/queue.rs` — the print queue (supply): `fit` (pin, pool,
  `matching::incompatibility`, blocked G-code; busy and filament problems
  reported, not refused), `next_for`, `print_ended` (called wherever a
  print ends: `printing::apply`, the send task, the sweep, rejections).
  Storage `db/queue.rs` (order in `ENTRY_ORDER`); API `queue_api.rs`.
  Sends go through `prints_api::send_plate` (claims the entry before the
  print, gives it back if nothing is sent; a direct send takes the
  plate's oldest queued entry). Page `Queue.tsx`
- `src/dispatch.rs` — send modes (`printer_dispatch`: manual | confirm |
  yolo, `set_by`, `bed_clear_at`): `ready()` (pure, tested) decides,
  `run` ticks every 15 s and on `poke` (queue changes, prints ending),
  sends through `queue_api::send_entry` as the mode setter, skips refused
  plates for 10 min (in memory). YOLO goes on after failed prints (the
  printer checks its bed), but after a start the printer refused
  (`printing::refused_start`) it waits for the bed. The bed counts as cleared (`watch`, on every
  printer report) when `PrinterStatus.door_open` goes open → closed
  (Bambu: `bambu::status::door_open` by serial prefix, `home_flag` /
  `stat` bit 23; Klipper: a `gcode_button`/`filament_switch_sensor` named
  "door") or a PrusaLink printer turns READY. `printing::bed_not_ready`
  (Bambu codes for foreign objects, no plate, door open) sends a refused
  start back to the queue (`queue::bed_not_ready`), no outcome recorded
- `src/pools.rs` — printer pools (`db/pools.rs`; API in the same file):
  `operates(state, viewer, printer)` gives operators of a pool, for its
  printers, what admins have: the queue in full (`operates_entry`), send next,
  control (`prints_api::can_control_print`, `control_printer`), outcomes,
  seeing the prints. Admins aren't operators by default (src/CLAUDE.md).
  `mixing` (site setting and per pool) is for the auto-plater
- `src/autoplate.rs` — plates for missing copies: `candidate` (an item
  with a FarmSlicer recipe whose model is on the server), `batches` (same
  config, mixing rule), `plate_batch` (`AppState::arrange` →
  `slicer::Slicer::arrange` → slice_core, a new server job with copied
  model files, `job_items` per plate, a queue entry per plate,
  `run_slice`). A job that fails to slice cancels its queued entries
- `src/projects.rs` — projects (demand): items (a part × quantity, with a
  recipe: a job and one of its models); `job_items` says which items a
  job plate's parts count for (one item per part: `model:N` or
  `object:<name>`, `part_key`); progress per item is counted in SQL
  (`db/projects.rs` `project_progress`: outcomes, unchecked/active prints,
  queued entries), `refresh` moves open ⇄ printed. `link_job` /
  `recipe_item`; `POST /api/jobs`'s `project` field
  (`server::JobProject`). API in `projects_api.rs`; pages
  `Projects.tsx`, `Project.tsx`, `components/JobProjects.tsx`
- `src/outcomes.rs` — how prints came out: a print's *lines* (one per kind
  of part: FarmSlicer jobs from `plate_json` by model, uploads from
  slice_info's `<object>`s (`Plate.objects`), else one line of one copy),
  checking a record (every copy good or failed, failed ones with a reason
  from `REASONS`), automatic records when the printer fails/stops a print
  that started (`record_automatic`, called from `printing::apply`) and,
  with the site setting `finished_outcome=good`, when it finishes.
  Storage `src/db/outcomes.rs` (`print_outcomes`, `prints.outcome*`);
  `POST /api/prints/{id}/outcome`, the Prints page's `OutcomeDialog`.
  Plan: `plans/plates-and-print-queue.md`

## Accounts, permissions and sharing

- Accounts (`src/auth.rs` policy + WebAuthn RP, `src/auth_api.rs` handlers,
  `plans/auth.md`): **passkeys only, no passwords**, no configured secrets.
  Ceremonies are start/finish pairs with a server-held `flow_id` (5 min, in
  memory): `/api/auth/setup/*` (first run, creates the owner),
  `/api/auth/login/*` (by username, or discoverable without one),
  `/api/auth/invite/{token}/*` (enrol through an admin-issued link),
  `/api/auth/recover/*` (username + one-time recovery code),
  `/api/me/passkeys/*` (add more). Credentials (`webauthn_rs::Passkey` JSON),
  session tokens, API keys, invite tokens and recovery codes live in SQLite,
  the secrets as SHA-256 only. RP ID = host of the first `FARMSLICER_ORIGINS`
  entry . Every `/api` route except health/auth goes through
  `auth::require_auth` (attaches `CurrentUser`); handlers check capabilities
  with `auth::require`. `FARMSLICER_NO_AUTH=1` short-circuits all of it for
  local dev. `tests/passkey-e2e.mjs` is a software-authenticator end-to-end
  test.
- Remote access (`plans/remote-access.md`): `FARMSLICER_LAN_HEADER` names the
  header the reverse proxy sets to `1` on LAN requests; anything else is
  "remote" (fail closed). `auth::remote_gate` limits the public routes to
  health, status, passkey login/logout and invites; `auth::authenticate`
  accepts from the internet only `sessions.method = 'passkey'` sessions of
  full accounts with `users.remote_access`, and API keys only when they are
  integration keys an admin let out (`api_keys.remote`, scoped routes only via
  `integration::allows`), never personal keys. Every `start_session` call
  names its method (`auth::VIA_*`).
- Groups (`src/groups.rs`): a tree; direct memberships (`member`/`manager`,
  `active`/`pending`); settings JSON inherited down the tree (`listed` and
  `subgroups` are per group). `jobs.group_id` charges and shares a job; job
  visibility = creator, active members if `shared_library`, managers of the
  group or an ancestor, admins. Account `kind` `full`|`guest`: guests have no
  credential (long session + one-time sign-in codes stored in
  `recovery_codes`); `auth::require_full` blocks them from API keys, printers,
  profiles, group creation. Quotas are checked in `create_job` (429).
- `src/permissions.rs` — capabilities and roles: site `Cap`s from
  `users.role`, group `GroupCap`s from `group_members.role` (held in that
  group and below), built-in roles in code (owner, admin, user; manager,
  member), custom ones in `roles` (`src/db/roles.rs`, API `src/roles_api.rs`).
  `auth::authenticate` fills `User.caps`; `auth::require(&user, Cap::X)` and
  `Viewer::can` / `can_in(tree, g, GroupCap::X)` / `can_govern` /
  `can_edit_job` are the checks. Nobody grants what they don't hold
  (`permissions::outranks`, `Viewer::can_give_group_role`). Suspended accounts
  (`users.suspended_at`): refused in `authenticate` and
  `auth_api::start_session`. `src/audit.rs` + `src/db/audit.rs`: the audit log
  (`audit::record`), `GET /api/audit`. Web: `web/src/roles.ts`,
  `pages/Roles.tsx`, `pages/Audit.tsx`; `useAuth().can(cap)`, nav items carry
  `cap`. Plan: `plans/organization-and-access.md`
- `src/access.rs` — printer access: rules (`printer_access`: target
  printer|pool|model (= `machine_profile`)|site, principal, allow|approve|
  deny, approvers), first match from the printer down (`decide`);
  certifications (`certifications`, `user_certifications`); storage
  `src/db/access.rs`, API `src/access_api.rs`, page `pages/Access.tsx`.
  Enforced in `prints_api::send_plate_now` (requester = sender, or the
  queue entry's `created_by`; a sender who `can_approve` lifts an approve
  hold) and `queue::fit` (`refused` / `needs_approval`; dispatch skips
  both). A held print's `print_access_holds` row says what held it;
  `prints_api::can_approve_print` needs every reason liftable.
  `standing` is what people are shown (the Print dialog's targets, `GET
  /api/printer-access/mine`: Account, and the Slice page's Print on): an
  approval they could give themselves counts as allowed
- `src/groups.rs` — group tree, inherited settings, `Viewer` (permissions
  per request, see src/permissions.rs), job visibility, seasons; `src/groups_api.rs`
  (groups, members, links, library, usage, site settings);
  `src/join_api.rs` (join flow, guest accounts); `src/quota.rs`
  (rules, periods, three-layer check). Plan: `plans/groups-quotas-registration.md`
- `src/shares.rs` — sharing (`shares`; storage `src/db/shares.rs`):
  `groups::Grants` (loaded in `Viewer::load`: shares with the user or a
  group on their path, folders expanded to their filed items, libraries
  by group) feed `Viewer::shared_job` / `shared_project`; `can_see_job`
  = own sight or any share, `can_use_job` (send, queue, model download)
  needs `use`, `can_edit_job` `edit`, `owns_job` (delete, move group,
  share) none of that. Job lists add `JobFilter.shared_ids`. Public
  links: `public_routes` (`/api/public/shares/…`, in `open_to_remote`),
  `public_links_for` (the item's group's inherited `public_shares`
  setting, else the site setting `public_shares`; checked on every
  open, so turning it off stops links; turning a group's on where it
  would be off takes `settings.manage`), page `pages/SharedLink.tsx`
  (`/s/:code`, outside the Gate); `components/Share.tsx` (button + dialog)
- `src/folders.rs` — library folders (`folders`, `folder_items`; storage
  `src/db/folders.rs`): a library is `("user", creator)` for items with no
  group or `("group", id)` (`library_of`); a folder holds only its
  library's items; `GET /api/folders` returns folders, libraries and
  placements, joined in `web/src/pages/Library.tsx` (file browser, drag
  to file), shared ones too (`shared`; a library only partly shared
  lists its shared folders as `roots`, browsed from those;
  `Grants.folders`). Changing a job's or project's group clears its placement;
  deleting a folder moves its contents to its parent
- `src/labels.rs` — labels (`labels`, `label_links`; storage
  `src/db/labels.rs`): scope user | group | site, `can_see` /
  `can_manage`, putting a shared label on an item needs `edits_item`.
  `GET /api/labels` returns the links too, filtered to what the caller
  sees, so list endpoints carry no labels: the web app joins them
  (`web/src/labels.ts` store, `components/Labels.tsx` chips, picker and
  filter, `pages/Labels.tsx`). Colours are names mapped to `--label-*`
  tokens. Deleting a job, project, printer or group drops its links; a
  group's or account's own labels go with it
- `src/sessions_api.rs` — signed-in devices (`src/db/sessions.rs`:
  `sessions.last_seen`, `user_agent`, set by `auth::identify` at most
  once a minute via `touch_session`); `components/Sessions.tsx`
  (Account's devices, Users' "Devices and keys")

## Integrations and events

- `src/events.rs` — every event goes through `emit` → `webhooks::enqueue`
  (print status from `printing::apply` and the send task, outcomes from
  `outcomes::after_record`, item/project from `projects::refresh` via
  `project_items.done_at`)
- `src/integration.rs` — integration keys: `api_keys.scope` (JSON
  `Scope`: group, client_ref, permissions); `auth::require_auth` puts a
  `KeyScope` extension on every request and runs `integration::allows`
  (route allowlist) and `check_data` for scoped keys; handlers that care
  (`projects_api`, `create_job`, `upload_package`, usage) read
  `Extension<KeyScope>`. Also `GET /api/usage/prints` (a plate's usage is
  split between projects by copies). `src/webhooks.rs` — webhooks
  (`db/webhooks.rs`), hand-rolled HMAC-SHA256 (RFC 4231 vectors in its
  tests), a delivery task (`webhooks::run`) on its own reqwest client
  with Mozilla's roots (`webpki-roots`; the printers' client accepts any
  certificate), retries per `RETRY_AFTER`
- `src/print_host.rs` — FarmSlicer as an OctoPrint print host for desktop
  slicers (`/api/octoprint/api/{version,files/local}`, key in `X-Api-Key`):
  uploads via `prints_api::store_upload`, "Upload and print" queues via
  `queue_api::enqueue`; errors plain text. `src/mcp.rs` — the MCP server
  (`POST /api/mcp`, stateless Streamable HTTP, API keys only): every tool
  forwards to REST routes through the protected router (`mcp::install`,
  `oneshot` with the caller's headers), so permissions and integration
  scopes apply unchanged; `Tool.routes` filters tools/list per scope.
  `GET /api/mcp/tools` + `POST /api/mcp/call` serve the same tools to the
  signed-in page, which registers them with the browser (WebMCP,
  `web/src/webmcp.ts`: `document.modelContext`, unregistered by an abort
  signal on sign-out).
  Plan: `plans/slicer-upload-and-mcp.md`
- `src/notifications.rs` — Web Push (`db/notifications.rs`:
  `push_subscriptions`, `users.notify_prefs`): `events::print_status` and
  `events::approval_requested` call `print_event`; recipients are only
  subscribers, by `relations` (mine = sent it or made the job, operated,
  managed, all) and `prefs_of` (defaults in `default_prefs`), approvals
  only to `prints_api::can_approve_print`, never whoever just stopped it
  (`stopped_by`, in memory). RFC 8291 encryption and RFC 8292 VAPID on
  the OpenSSL already linked (HKDF = `webhooks::hmac_sha256`); the VAPID
  key is made on first use (setting `vapid_key`). Endpoints: an allowlist
  of push services (`PUSH_SERVICES`; `FARMSLICER_PUSH_SERVICES` adds
  origins, for `tests/notifications-e2e.mjs`'s fake one, which decrypts
  with Node's crypto). Not retried; 404/410 forget the device. Client:
  `web/src/notifications.ts`, `components/NotificationSettings.tsx`
  (Account page), the handlers in `web/public/sw.js` (a tap posts
  `farmslicer.open` to an open window, which routes there itself:
  `serviceWorker.ts` `onOpenRequest`). Plan: `plans/notifications.md`

## C++ (cxx/) and the browser engine

- `cxx/slice_core.{hpp,cpp}` — **the** slicing pipeline, `slice_models`:
  config from JSON via temp file on top of `FullPrintConfig::defaults()`, then
  `Preset::normalize` (every filament key an entry per filament, as the
  desktop app loads presets) and, for several filaments, purge volumes from
  their colours (`complete_flush_volumes`, the CLI's method) → the plates
  (`build_plates`: one Model, each model file once, each copy an instance of
  its objects, rotated, centred on its offset and dropped onto the bed by
  itself; every plate in the same bed coordinates) → per plate, as the desktop
  app does (one `Print` each, `select_plate` marks only that plate's instances
  printable, a copy of the config): a `BuildVolume` check naming the part that
  doesn't fit → Print::apply/validate/process/ export_gcode (plate N to
  `plate_gcode_path`: `<job>.plateN.gcode`, plate 1 the job's own) → stats
  (totals), its `PlateData` and thumbnail → one package with every plate (with
  libslic3r's filament-to-nozzle map); errors and warnings say "plate N:" when
  there are several. `arrange_models` (native only: `FARMSLICER_ARRANGE`, set
  by build.rs; libnest2d isn't in the wasm engine) packs copies with
  libslic3r's arrange as the desktop app does: per copy the convex hull of its
  instances (`build_plates`' `CopyGroups`), inflation = spacing / 2, the bed
  less the skirt (`get_shrink_bedpts`), `bed_exclude_area` as fixed obstacles
  on every plate. On multi-nozzle printers the prime tower goes where the
  desktop app puts it (x 165, y 250, then inside the area every nozzle
  reaches: `place_wipe_tower`, `fit_wipe_tower`). With a Manual map, a
  filament the export's G-code check says its nozzle can't reach moves to the
  other nozzle and the plate is sliced again (layers kept); G-code a nozzle
  can't reach is refused (`check_nozzle_reach`, any mode). The `Print` lives
  in zeroed memory (`ZeroedPrint`; `issues/libslic3r-fake-wipe-tower.md`).
- `cxx/thumbnail.{hpp,cpp}` — software rasteriser for plate thumbnails (no
  GL anywhere) and the label/logo overlay (stb_truetype from libslic3r's
  Emboss.cpp; logo arrives as RGBA). slice_core passes it to
  `export_gcode` as the thumbnail callback and writes the Bambu
  `.gcode.3mf` with libslic3r's `store_bbs_3mf` (Options::package_path)
- `cxx/slicer_bridge.{h,cpp}` — thin cxx glue around slice_core
- `cxx/nanosvg_impl.cpp`, `cxx/color_space_shim.cpp` — NanoSVG and
  `RGB2HSV` (libslic3r's flush model needs it): upstream keeps both in GUI
  code
- `wasm/` — Emscripten superbuild (`CMakeLists.txt`), C bridge
  (`bridge/farmslicer_wasm.cpp`: `fs_version`, `fs_slice`, `fs_slice_start` (mt),
  `fs_set_options` (package + thumbnail overlay for the next slice; the
  package lands in MEMFS at the report's `package` path), `fs_cancel`,
  `fs_free`; `Module.fsLive` gets the live view's frames), vendored
  find-modules/shims/patch, `build.sh`, tests
- `web/demo/` — the public demo: the app with a backend in the visitor's
  browser, a service worker over recorded answers
  ([README](../web/demo/README.md)). `web/src/demo.ts` (`DEMO`) is the app's
  side: what only a real server can do isn't offered there
- `web/src/engine/` — browser engine: `client.ts` (main thread API),
  `worker.ts` (Web Worker hosting the module), `types.ts`

## Web: shell and shared pieces

- `web/src/index.css` — one stylesheet; its top is the design system: tokens
  on `:root` (surfaces `--bg*`, `--text*`, `--accent`, semantic colours and
  their soft `--tone-*` backgrounds, radii, shadows), the light theme (system
  preference, or `data-theme` on `<html>` from `web/src/theme.ts`; index.html
  applies it before the first paint), and base styles for every control. The
  camera stays dark in both themes (a token override on its container), and so
  do the 3D views unless `data-viewer="site"` (the Account page's "3D views");
  their three.js colours are `components/viewer/palette.ts`. Shared pieces: `btn-primary` (+ `btn-inline`), `btn-sm` (+
  `btn-ghost`, `btn-icon`, `btn-accent`, `btn-danger`), `segmented`,
  `list-toolbar` + `search-field`, `status-badge`, `empty-state`
- `web/src/components/Choice.tsx` — the choice controls on React Aria
  (`react-aria-components`): `Chips` (a radio group drawn as `segmented`),
  `SelectField` (Select + ListBox, sections), `Choice` (chips for up to 4
  short options, else a list), `CheckField` (a checkbox), `ActionMenu` (a
  button with a list of things to do), `ColorButton` (swatch → ColorPicker).
  `inViewer` on a list opened from the 3D view: its popover is in `<body>` and
  would take the page's theme. `RadioRows`: a few choices with a line of
  explanation each. `rac-check` styles a React Aria Checkbox, `number-group` a
  NumberField
- `web/src/components/FormFields.tsx` — the fields of forms and lists, on
  React Aria: `InputField` (text, password, `rows` for several lines),
  `SearchField`, `NumberInput` (`number | null`), `DateField` ("YYYY-MM-DD" or
  "", with a calendar), `ComboField` (free text with suggestions, what
  `<datalist>` was). Label, hint, and error belong to the field.
- `web/src/components/Fields.tsx` — `NumberBox` (commits once per change:
  Enter, leaving it, or letting go of an arrow key, so undo gets one step;
  Escape puts the old number back; shown by `web/src/fieldNumber.ts`,
  unit-tested), `TextBox`, `SliderField` (one value; the preview's two-handled
  `LayerSlider` is its own). Their keys, and those of lists and menus, never
  reach the 3D view's shortcuts (`takesKeys` in ModelViewer.tsx). Plan:
  `plans/viewer-controls.md`
- `web/src/components/Tip.tsx` — tooltips: `Tip` around a button or a
  `<summary>` (hover, focus, long press on touch; a disabled one stays
  focusable so its tip can say why), `InfoTip` for text or a badge that only
  explains itself (`info-tip-text` underlines plain words), `TipLines` for
  several lines.
- `web/src/components/Icon.tsx` — the app's icons (hand-drawn SVG paths,
  no icon package) and `BrandMark`. `ArtIcon.tsx` — the pages' icons in two
  colours (sidebar, page title, empty list, search), drawn in `iconArt.ts` on
  the `--art-*` tokens, which are for icons, never text. A page without a drawing
  gets the plain icon. `PageHeader.tsx` — every page's
  title, subtitle and actions, plus `EmptyState` (icon, what's missing,
  the next step)
- `web/src/nav.ts` — the pages by sidebar section (Farm, Make, Setup,
  Admin) with icons and search keywords; `components/CommandPalette.tsx`
  (Ctrl/Cmd+K or `/`: pages, actions, printers, jobs, projects; matching
  in `web/src/search.ts`, unit-tested)
- `web/src/appUpdate.ts` — new builds without losing work: polls
  `/version.json`, and a newer build reloads the page only when `decide`
  (pure, unit-tested) allows: when someone goes to another page (`notifyLocation`,
  the path), or when the tab is hidden or idle and no form has unsaved
  edits (input outside `[data-autosave]`); never while `holdUpdate`
  holds it (a browser slice) or a dialog is open (`data-update-safe`
  ones excepted). Savers (`beforeUpdate`) run first. One reload per
  version (`farmslicer.reloadedFor`): a stale cached page gets the banner
  (`components/UpdateBanner.tsx`), not a loop. The version is the commit
  (`web/src/build.ts`; `GIT_SHA` build arg in Docker, else `git`)
- `web/public/sw.js` + `manifest.webmanifest` + icons — the installable app.
  The service worker has **no fetch handler and no cache** on purpose
  (appUpdate.ts needs index.html from the network); `web/src/serviceWorker.ts`
  registers it (`serviceWorkerReady()` for push, see `src/notifications.rs`),
  `installApp.ts` + `components/InstallApp.tsx` the sidebar's "Install app".
  The server sends `/sw.js` and the manifest with `Cache-Control: no-cache`
  (`server::cache_control`). The icon's sources: `web/icons/`
- `web/src/changelog.ts` — What's new (`components/WhatsNewDialog.tsx`,
  `whatsNew.ts`: unseen per browser in localStorage, nothing from before
  the account, only the newest on a first visit; opens after sign-in, or
  a dot on the sidebar link after an unattended update reload)
- `web/src/source.ts` — the "Source code" link (AGPL §13): the template
  is `/api/auth/status`'s `source_url` (`auth_api::source_url`,
  `FARMSLICER_SOURCE_URL`), `{commit}` = `build.ts`'s commit; shown in the
  sidebar and under every sign-in card (`components/SourceFooter.tsx`)
- `web/src/errorReporting.ts` — automatic error reports (window errors,
  rejections, `console.error`, error boundaries, `/api` 5xx and network
  failures), batched and deduplicated, queued in localStorage until signed
  in (`setSignedIn` from App.tsx); the console wrappers always call the
  original first (never filter console output). Also the ring buffer of
  recent console messages that manual feedback attaches.
  `components/ErrorBoundary.tsx`, `components/FeedbackDialog.tsx` (the
  sidebar's "Send feedback"), `pages/Feedback.tsx` (admin triage / "My
  feedback"), `feedback.ts` (types, labels)

## Web: slicing and the model editor

- `web/src/pages/Slice.tsx` — the plate (Prepare) and the last slice
  (Preview, `components/SliceResult.tsx`: progress, layers, warnings,
  Send), profile cascade, Supports (`components/SupportsPanel.tsx`; the
  choice of materials is `web/src/supports.ts`, unit-tested), overrides,
  **Compute** selector (Auto / Server / This browser), re-slicing
  (`?from=<job>`), what it proposed (`proposed`), models kept in the
  browser (`web/src/localModels.ts`, IndexedDB). Plan:
  `plans/slice-print-flow.md`. "Print on" first
  (`web/src/printTargets.ts`, `components/TargetPicker.tsx`); one
  filament list, the target's loaded spools first (`web/src/filaments.ts`:
  spool → profile, notes; `components/FilamentPicker.tsx`); every machine
  change moves the picks onto its profiles (`web/src/retarget.ts`: twins
  by name, layer height, material, loaded spools; all unit-tested).
  Re-target: `?from=<job>&printer=<id>[&go=1]` (SendDialog's "Slice for
  X"), recorded as `jobs.retargeted_from` (the family's first job; the
  Job page's "Also sliced for")
- `web/src/sliceDraft.ts` — the Slice page's work in progress per tab
  (sessionStorage id → IndexedDB `drafts`, `web/src/idb.ts`): restored
  whenever the page opens in that tab, saved as it changes, before an
  update reload and on leaving; the files only when they change
- `web/src/sliceHistory.ts` (pure, `web/test/slice-history.test.ts`) +
  `web/src/sliceCache.ts` — the Slice page's recent slices, kept in this
  browser (IndexedDB `farmslicer-slices`, its own DB: `slices` by the
  SHA-256 of everything the job form sends that changes the slice, models
  by digest, the resolved profile, the nozzle plan; `gcode` Blobs by
  `<job>:<plate>`), least recently used evicted past the limits. A match
  is shown instead of sliced (same job, `Slice again anyway` forces one).
  `components/SliceHistory.tsx` (the list), `components/sliceGcode.ts`
  (plate source: memory, cache, else the URL with the bytes kept: the
  parse worker hands them back with `keep`), `preview/useGcode.ts` +
  `load.ts`'s parsed-file memory, `preview/SliceCompare.tsx` (overlay:
  A tinted, then B with `EqualDepth` grey and `LessDepth` blue, so
  identical paths are grey; side by side with one camera; heights by Z).
  Plan: `plans/slice-history-and-diff.md`
- `web/src/components/SettingsBrowser.tsx` — the slicing settings as a list to
  search and filter (Common | All | Changed), for the Slice page
  (`OverridesPanel.tsx`) and the profile editor. Matching:
  `web/src/settingsSearch.ts` (pure, unit-tested), over the names, keys,
  categories, options, and `aliases` (other slicers' names) in
  `data/settings-schema.json`. `default` is libslic3r's, shown on the Slice
  page for what the profiles leave out; `share`: a size that takes "105%" too
  (`src/config_policy.rs`). Plan: `plans/settings-search.md`. Its rows are
  `SettingInput.tsx` (its `SettingControl` alone for a model's own settings in
  the 3D view) + `web/src/settingValue.ts` (unit-tested): typed numbers aren't
  rounded to the setting's step, and "105%" stays a share
- `web/src/slicerWarnings.ts` — sorting a job's warnings: support ones,
  others, technical notes (older jobs; the server now only logs those)
- `web/src/model/` — the editor's model library (pure TS, `web/test/model.test.ts`):
  `mesh.ts` (indexed meshes, column-major Mat4 like three's), `xml.ts`,
  `stl.ts`, `threemf.ts` (reads core 3MF, the production extension,
  Bambu/Orca/Prusa metadata and core colours; writes OrcaSlicer's dialect:
  a mesh object per volume, components, `model_settings.config`, paint
  attributes), `paint.ts` (TriangleSelector ported: the same split tree and
  hex strings as `paint_color`/`paint_supports`/`paint_seam`/
  `paint_fuzzy_skin`, brushes, fills), `document.ts` (ModelObject →
  volumes: part, modifier, negative, enforcer, blocker; filament; settings;
  paint), `load.ts` (files → objects; `modelFile`: the upload, the STL
  while untouched else a 3MF, deterministic bytes), `primitives.ts`,
  `cut.ts` (plane cut with capped faces, paint carried over; plug, dowel,
  snap and dovetail connectors as part/negative volumes, placed along the
  cut face's principal axis). Plan: `plans/model-editing.md`
- `web/src/components/viewer/` — the Slice page's 3D view, Z-up in slicer
  coordinates with the origin at the bed centre: `part.ts` (`PartShape`: a
  loaded model, its convex hull (capped input, see the file) and overhang
  cache, shared by copies; `Part`: one copy's placement, fit against the bed,
  look), `layout.ts` (footprints = 2D hulls, kept apart by separating axes;
  parts overlap only if their meshes do too, `collide.ts`, so a part may stand
  in another's hole; free spots for Duplicate/Add/Fill, shelf-packing Arrange and `arrangeOnPlates`
  for what one plate can't hold), `overhangs.ts` (faces under the support
  threshold off the plate, points that start in mid-air; the amber/red
  overlay), `Bed.tsx`, `drag.ts` (pointer rays, snapping, dragging a part),
  `Gizmo.tsx` (move arrows, rotate rings, lay on face, for the selected part).
  `ModelViewer.tsx` holds every plate's parts (`Part.plate`), shows one plate
  at a time (a model = `PartShape` built from a `ModelObject`; a copy = `Part`
  with rotation and scale; `history.ts` undo/redo; `ObjectPanel.tsx`,
  rendered into the Slice page's Objects tab;
  `PaintTool.tsx` (BVH raycasts, settings through a ref: the canvas is a React
  root of its own and gets props a frame late); `CutTool.tsx` (the plane's
  arrow and tilt rings); `MeasureTool.tsx` + `measure.ts`; a multiple
  selection is `selectedId` (the part the tools act on) plus `alsoIds`, moved
  together by `followGroup`) (tabs), and reports `PlateState` (files in plate
  order, the plates with parts, fit, overlaps) and the support check.

## Web: jobs, prints and the G-code preview

- `web/src/pages/Job.tsx` — `/jobs/:id`: facts, slicer warnings (support
  ones in red), progress, the preview per plate (`?plate=&layer=`, 1-based,
  kept in the URL), G-code check, Print…, a link to its prints under way,
  and "Compare with…" (`?compare=<job>`: `components/ComparePicker.tsx` lists
  the jobs, `web/src/jobCompare.ts` says what they differ by, unit-tested;
  `preview/SliceCompare.tsx` shows the two).
  `web/src/links.ts` (`previewPath`, `printPath`) is how every page links
  to a sliced plate; `web/src/jobConfig.ts` reads a job's bed, plates and
  colours for the preview
- `web/src/pages/Print.tsx` — `/prints/:id`: the plate's preview following
  the printer (`GcodePreview`'s `live` prop), status, camera, controls,
  outcome. Where the print is: `components/preview/live.ts` (pure,
  `web/test/preview-live.test.ts`): `PrinterStatus.file_position`
  (Klipper `virtual_sdcard.file_position`, OctoPrint `progress.filepos`)
  against the parser's byte offset per segment (`Extrusions.offset`;
  printers get the plate's bytes as the preview serves them), else the
  layer plus an estimate in it from the time since it changed (`layer_age`
  in `GET /api/prints/{id}` for a page opened mid-layer), else the
  percentage over the layers' times. `ViewRange.ghost` (scene.ts) draws
  the rest of the file as a faint see-through line strip on the same
  buffers (option in the preview, `localStorage` `farmslicer.preview.ghost`,
  default on while following a print). Its "flat" kind, for the camera's view,
  is equally faint however many layers overlap. `components/SlicedName.tsx`: a
  model's name that opens its preview, or says "Not sliced" with a Slice
  button (`/slice?from=`). Plan: `plans/sliced-view-everywhere.md`
- `web/src/pages/Filament.tsx` — `/filament`: the inventory's tabs, each in
  `components/inventory/` (`StockTab`, `SpoolsTab`, `UsageTab`, `OrdersTab`,
  `SetupTab`; hooks in `hooks.ts`). `inventory.ts` has the types and the pure
  helpers (levels in words, use per day, an order as text), unit-tested.
  `pages/Spool.tsx` — `/filament/spools/:id`, where a label's QR code goes;
  `pages/SpoolLabels.tsx` — labels to print, on sheets or a label printer
  (`uqr`); `pages/FilamentOrder.tsx` — one order, which prints as a purchase
  request (`@media print` in `index.css`). `LowStockBanner` is in
  `Layout.tsx`, for people who can restock (what they hid is in
  localStorage); `LoadSpool` says which spool is in a tray, from here and
  from a printer card. Changes call `inventoryChanged()`, which reloads the
  banner
- `web/src/components/preview/` — the G-code preview. `GcodePreview.tsx`
  (`source={{url}}` or `{{data}}`: text, bytes or a Blob already in memory;
  optional `bed`, `filamentColors`): layer range slider (`LayerSlider.tsx`),
  move scrubber, colour modes + legend (`colors.ts`, `features.ts`:
  feature names folded onto OrcaSlicer's), summary. `parser.ts` (pure, no
  DOM; `web/test/`) runs in `worker.ts`, started by `load.ts`; output
  (`types.ts`): extrusions as a point chain with gap segments, 16-bit
  sizes/speeds, travels, retractions, per-layer offsets. `scene.ts`:
  instanced beads drawn straight from those arrays in 256k chunks (layer
  range = instance count + a shader lower bound), lines above
  `BEAD_BUDGET`, lines while the camera moves above `MOVING_LINES`. Same
  scene convention as `viewer/` (bed centre at the origin), damping off.
  Filament colours: a sliced file always names one per filament, but
  without a chosen colour it's a placeholder (libslic3r's orange, or
  slice_core's grey and white; the config says "", and slice_core purges
  for the worst case), so pages pass the real ones
  (`jobConfig.ts` `jobColors`; `printColors` adds the spools the print was
  sent to, `prints.filament_colors`, written by `printing::spawn_send`);
  null = not known, drawn in a false colour (`colors.ts`). "False colours"
  (`useFalseColors.ts`) does that for all
- `web/src/components/PrintWatch.tsx` — the print page's video and layers:
  Video, Both, or Layers (`WatchSwitch.tsx`, also in `CameraModal.tsx`;
  `?view=` in `printPath`). Comparing hides the separate preview, so the
  model is never drawn twice (not while the divider is still held: the page
  would move under the pointer). `preview/usePrintLayers.ts` is what the
  preview of a print needs, for both; `GcodePreview`'s `folded` puts its
  side panel behind a Legend button. Plan: `plans/watch-print.md`
- Model against camera (the divider over a print's video, the preview's "Camera angle"):
  `web/src/printerCameras.ts` (pure) has where each printer model's camera
  sits and how its lens bends, measured by hand; a model not in it has
  neither, and a printer without its camera has no "Camera angle"
  (`cameraOf`). The camera is fixed to the frame and the bed moves down,
  so one pose, relative to the nozzle's height, fits every layer.
  `components/PlayerCompare.tsx` (the divider, on printer cards and in
  `CameraModal` while printing, and in `PrintPlayer`; at rest at the right
  edge, and the G-code is asked for once it's moved; `compare.ts`, pure, is
  where it goes),
  `preview/CameraRender.tsx` (flat render to a texture, then a mesh that
  bends it), `preview/past.ts` (pure: which layer a moment of the recording
  or timelapse shows; estimated without `layers`), `preview/planner.ts`
  (pure: when each move happens, as a printer plans it; `live.ts`
  `momentAt` places the nozzle by it, travels and wiper trips included),
  `preview/useLivePosition.ts`. How to measure one: `plans/print-videos.md`

## Build, tests and the rest

- `build.rs` — compiles the bridge + slice_core, links ~50 static libs
- `Dockerfile`, `.dockerignore`, `docker/cmake-stubs/` — the image
- `.github/workflows/build.yml` — check → wasm → image (registry build cache)
- `.github/workflows/release.yml` — a version tag promotes an image build.yml made
  and drafts the release (`docs/releases/<version>.md`), with the complete source
  from `scripts/source-bundle.sh`; `tests/image-smoke.mjs` tries the image first
- `extern/OrcaSlicer/` — submodule @ v2.4.2 (libslic3r + 11k vendor profiles)
- `data/` — runtime (gitignored): SQLite db, models, G-code
- `tests/` — API end-to-end tests (`run-e2e.sh`, `lib.mjs`, `*-e2e.mjs`: one
  per printer protocol, plus job history (models, plates, delete, the defaults
  report), G-code preview, feedback, placement, ...).
  `tests/fixtures/profiles/`: a tiny profile tree (H2D, X1C)
- `tests/fake-printer/` — Docker fake Bambu printer (mosquitto TLS + vsftpd
  with `require_ssl_reuse`); `tests/fake-{moonraker,octoprint,prusalink,sdcp}/`
  — Node fakes the e2e tests start in-process (`tests/fake-lib.mjs`: WebSocket
  server, multipart); `tests/fake-octoprint/Dockerfile` — real OctoPrint +
  Virtual Printer for conformance runs
- `plans/` — living plans
- `NOTICE`, `THIRD-PARTY-NOTICES.txt` — the licence split (own code
  AGPL-3.0-or-later, libslic3r builds AGPL-3.0-only) and everyone else's
  notices, not committed: CI and the Dockerfile's `notices` stage write it
  with `scripts/third-party-notices.mjs` (Rust: `cargo metadata` for Linux;
  npm: web's production tree; C++/data:
  `scripts/third-party-notices/native.json` + texts in `native/`, collected by
  `harvest-native.mjs` on buildhost). The Vite build serves them (and
  `LICENSE`, `NOTICE`) from `dist/web` and fails if a bundled npm package
  isn't listed; the image has them in `/app`
