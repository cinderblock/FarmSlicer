# src: the server

Rules and traps for the Rust side. What each module is:
[docs/architecture.md](../docs/architecture.md).

What needs no server (profiles, packages, the G-code check, matching plates to
printers) is in `crates/core`, which the public demo runs in the browser: no
network, database or clock there, and nothing that doesn't compile for
`wasm32-wasip1`.

## Permissions and accounts

- **No `admin` checks anywhere.** Every gate names a capability:
  `auth::require(&user, Cap::X)`, `Viewer::can` / `can_in`. Nobody grants what
  they don't hold (`permissions::outranks`).
- `pools::operates` covers pool operators only. Site-wide rights are a
  capability of their own, so callers check `Cap::PrintersOperate` too.
- Every `/api` route except health and auth goes through
  `auth::require_auth`. Remote access fails closed: a request without the LAN
  header is "remote", and only the routes in `open_to_remote` answer it
  without a session. Every `start_session` call names its method
  (`auth::VIA_*`).
- The reverse proxy (ops Caddy) that sets `FARMSLICER_LAN_HEADER` must be
  updated only after an app that knows the header is live.
- Passkeys only, no passwords. Session tokens, API keys, invite tokens and
  recovery codes are stored as SHA-256 only. The RP ID is the host of the first
  `FARMSLICER_ORIGINS` entry: changing it orphans every passkey.
- MCP tools forward to the REST routes with the caller's headers, so
  permissions and integration scopes apply unchanged. Keep it that way: no tool
  goes around the router.
- `config_policy`: members get the settings-schema keys only (no G-code keys),
  and nobody gets `post_process`. Settings inside an uploaded 3MF go through it
  too (`model_check.rs`).
- `package::zipcheck` runs before anything reads a package or a 3MF.

## Printers

- **SDCP: send only Elegoo's own payloads.** A surprise can crash the printer
  mid-print.
- Moonraker: never start while paused; Klipper would replace the job.
- OctoPrint: select + print, never `start`. How a print ended comes from
  events, because the file stays selected. Its nozzle size is a profile
  default, not a reading.
- Bambu FTPS: the data channel must resume the control channel's TLS session.
- HMS and `print_error` texts are Bambu's: fetched at run time, never shipped
  in the repo or the image.
- Printers' clocks are hours to days off. Recordings are measured from the
  print's uploaded file.
- The printers' HTTP client accepts any certificate. Anything on the internet
  gets its own client with real roots, as `webhooks.rs` does.
- Call `PrinterHub::sync()` after any change to a printer.
- A camera snapshot is a frame that arrived after the request, or an error:
  never the feed's backlog, never a blank picture (`camera/still.rs`). People
  and agents decide from it that a bed is empty.
- Specialty spools are never picked automatically: not by `suggest_mapping`,
  the queue, dispatch, `nozzles::plan`, the Slice page's defaults, or MCP. A new
  automatic path must exclude them. Sending to one needs `ams_mapping` naming
  the slot plus `allow_specialty: true`.
- A tray's `remain` counts only with an RFID tag (`Tray.tag`): external holders
  report 0 with a full spool on them. Filament used is taken off spools in one
  place, `inventory::print_ended`; readings correct it only between prints.
- Jobs tagged `printer_id` at slicing time are not sent automatically. Sending
  is an explicit `POST /api/jobs/{id}/print`.

### Adding a printer protocol

A driver module (link task publishing `PrinterStatus` through a `StatusSink`, a
`Handle` taking `Command`s, a send function, pictures, camera) plus a `Protocol`
variant (capabilities, connection fields) and an arm in `printer/hub.rs`,
`printing::send`, `printer_thumbs::fetch` and `printers_api::camera_kind`; a
fake under `tests/fake-<name>/` and a `tests/<name>-e2e.mjs`. The web UI needs
no change: it renders the protocol's fields and capabilities.

### What has been proved, and on what

- Bambu on real printers; Klipper against real Klipper + Moonraker (simulavr,
  `mainsail-crew/virtual-klipper-printer` built locally); OctoPrint against
  real OctoPrint 1.11.8 and 2.0.0rc6 (Virtual Printer). PrusaLink and the
  Elegoo Centauri Carbon (SDCP) only against the Node fakes: no hardware, no
  emulator. The Centauri Carbon 2 (MQTT) isn't supported. See
  `plans/printer-drivers.md`. When a printer is tried, update
  `issues/untested-printers.md`.
- Unverified on hardware: dual-nozzle (H2D) AMS mapping by nozzle (the `info`
  bits follow Bambu's own device code), the nozzle choice (`nozzles.rs`), and
  the external spool holders' sides (`vir_slot` 255 right, 254 left).

## Jobs, prints and data

- Migrations in `db.rs` are additive.
- `delete_job` returns the files to remove; the caller deletes them. Prints and
  incidents keep their history.
- Wherever a print ends, call `queue::print_ended`. Every event goes through
  `events::emit`.
- List endpoints carry no labels: the web app joins them from `GET /api/labels`.
- `resolve_config`: a flag missing from a filament takes libslic3r's default,
  never a neighbour's (`filament_is_support`).
- Profiles' `compatible_printers_condition` isn't evaluated (OrcaSlicer runs it
  through its PlaceholderParser): filaments and processes with only a condition
  are offered to every printer of the vendor.
- COOP/COEP headers go on every response. Pages also send `no-transform`, which
  keeps a proxy from injecting scripts that COEP would block.

## G-code check (`gcode/`)

- `data/orca.json` and `data/bambustudio.json` are generated. Regenerate with
  `FARMSLICER_REGEN_GCODE_DATA=1 cargo test gcode::harvest` (Orca; add
  `BAMBUSTUDIO_PROFILES=<release>=<dir>:...` for BambuStudio).
  `data/slicer.json` is hand-written.
- The time estimate leaves out start-sequence calibrations: 5-20 min prints
  read 0.5-0.9x of Bambu Studio's estimate (long prints ~1.0x). Multi-filament
  H2D projects read far too low: see `ISSUES.md`.
