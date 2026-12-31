# FarmSlicer

**[farmslicer.com](https://farmslicer.com)** · demo at
[demo.farmslicer.com](https://demo.farmslicer.com) (coming soon)

FarmSlicer™ is a web-first, headless slicing service for a small 3D print farm. Upload a model,
pick a printer and OrcaSlicer profiles, get G-code. The slicer is
[OrcaSlicer](https://github.com/SoftFever/OrcaSlicer)'s `libslic3r`, linked
natively into a Rust server **and** compiled to WebAssembly so the same engine
can run in the user's browser.

- **Backend:** Rust (axum + tokio), SQLite, libslic3r via a `cxx` bridge.
- **Frontend:** React + TypeScript + Three.js (Vite), served by the backend.
- **On a phone:** every page works on a phone: the menu folds into a top bar,
  lists become cards, and on the plate a finger turns the view (two pan and
  zoom) and selects a part, which can then be dragged.
- **Profiles:** OrcaSlicer's vendor profiles (machine / process / filament) with
  inheritance resolved server-side; per-job overrides and saved custom profiles.
- **The plate:** the Slice page's 3D view shows the selected printer's bed
  in the slicer's coordinates, with any number of parts: drop or add several
  model files, Duplicate the selected part into free space, Fill the plate
  with as many copies as fit, Arrange packs everything (A), Delete removes
  one. A job can have several plates (tabs above the view: add, delete,
  move a part to another plate); Arrange puts what doesn't fit onto new
  plates, and all of them are sliced together into one sliced project
  (`.gcode.3mf`), whatever the printer, each plate sent on its own. Move a part with arrows or by dragging it, rotate it with rings (15°
  snaps; Shift for free movement), or lay a face on the plate; position and
  rotation can also be typed. Both engines slice every part where it sits
  (copies of one model slice once). A part that leaves the printable volume
  or overlaps another turns red and can't be sliced. The slicer refuses one
  too.
- **Editing models:** each copy scales (all axes or one, by percent or to a
  size in mm) and mirrors; every change can be undone (Ctrl+Z, Ctrl+Shift+Z).
  Ctrl+click, Ctrl+drag (a box) or Ctrl+A selects several parts: they move,
  copy, paste, duplicate, change plate, delete and merge into one model
  together. Measure (U) gives the distance between two points (snapped to
  corners, with its X, Y and Z), or the angle between two faces and the gap
  between parallel ones.
  The Objects panel lists the models and their parts: rename them, pick a
  model's or a part's filament, add parts, modifiers, negative volumes and
  support enforcers or blockers (box, cylinder, sphere, cone), move and size
  them, and give a model or a modifier its own settings. Cut (C) splits a
  model on a plane (dragged and tilted in the view, or set by numbers),
  keeps either half or both, turns the upper half onto its cut face, and
  joins the halves with plugs or dowels (round, square, hexagonal), snaps
  (a split peg with a bulb) or dovetails (a key the upper half slides onto),
  with a gap for glue.
- **Multi-colour and painting:** the Slice page lists the model's filaments
  as slots, each with a colour; models and parts pick a slot. Paint on the
  models as in the desktop slicers: colours (N), supports to add or keep away
  (L), seams (P) and fuzzy skin (H), with a circle or sphere brush, whole
  triangles, smart fill, fill, or a band of heights. 3MF projects from Bambu
  Studio, OrcaSlicer and PrusaSlicer keep their painting, parts, modifiers,
  filaments and per-object settings; an edited model is sent as a 3MF the
  browser writes in OrcaSlicer's dialect, so it opens there too. Changes by
  height switch filament, pause, or swap the spool (the printer profile's
  colour-change G-code) from a layer on, on every plate or one; no free-form
  G-code.
- **Supports:** their own section on the Slice page, on by default (the
  slicer only adds them where a part needs them): style, only from the
  plate, and which filaments print them. With an AMS the interface (the
  layers touching the part) is printed in a support material matched to the
  part (Support For PLA, PLA/PETG, PA/PET, ABS...), preferring one loaded on
  the printers in question; the base stays in the part's filament unless
  you pick a cheaper one (that changes filament on every layer with
  supports). The view paints what hangs over nothing (amber where supports
  will hold it, red where it would print in the air) and says how much
  there is, before slicing.
- **Two nozzles (H2D):** FarmSlicer picks each filament's nozzle instead of
  leaving it to the slicer. First what a nozzle can print at all (the H2D
  prints PET-CF from the left nozzle only), then what's loaded: a filament found on only
  one side's AMS (on the printer picked, or on more of the printers the job
  may go to) prints from that side. The rest follow the printer's **nozzle
  priority** (Printers page): supports on the right and parts on the left
  by default, or the other way round, or "let the slicer choose" (least
  purging, as before). Parts and supports are kept on different nozzles.
  The Slice page shows the choice and why before slicing, the job page what
  the job got. If a part sits where its nozzle can't reach (each nozzle
  misses a strip of the bed), slicing moves that filament to the other
  nozzle, and refuses the plate when neither can print it.
- **Job history:** every job keeps its source models, profiles, plate and
  overrides. **Re-slice** opens a job's parts and settings on the Slice page
  to change and slice as a new job. A browser slice can keep its models on
  that device only (IndexedDB; the job is tagged **local** and can be sliced
  again from that browser). Jobs can be deleted, one or a selection, with
  their files.
- **Watching it slice:** while a job slices, the Slice page (and, for a
  server slice, its job page) shows it taking shape on the bed: each part's layer outlines as
  soon as it's sliced, then its walls, infill and supports as the slicer
  finishes each, then the layers filling in as the G-code is written. The
  finished G-code's preview takes over when it's done. Both engines do it:
  the browser engine hands the geometry to the page, a server slice streams
  it (`GET /api/jobs/{id}/live`).
- **Preview:** after slicing, the Slice page stays and shows the result
  (Preview, next to the plate's Prepare); every job's G-code is on its job
  page (`/jobs/{id}`) too, layer by layer, like the desktop slicers'
  Preview: toolpaths in 3D on the
  printer's bed, a layer range slider and a scrubber through the top
  layer's moves, colours by feature, filament, speed or layer time, feature
  types hidden from the legend, travel moves and retractions, time per
  feature and filament per tool. The file is streamed and parsed in a Web
  Worker, so 300 MB of G-code doesn't freeze the page. The page also shows
  the slicer's warnings (a part printing in mid-air first), the G-code
  check and "Print…". `?plate=N&layer=K` open a plate at a layer (the
  address follows the view), and every sliced plate's picture or name
  (Jobs, Prints, printer cards, the queue, projects, the library) opens it.
- **Watching a print:** a print's page (`/prints/{id}`) shows its plate
  following the printer: the move it's on where the printer says where it
  is in the file (Klipper, OctoPrint), else its layer (Bambu, Elegoo) with
  the move estimated from the time since the layer began, else its
  percentage over the slicer's time estimate. Moving the layers stops
  following; "Follow the printer" goes back. What's still to print is
  drawn as faint lines over what's printed (an option, remembered per
  browser). Status, camera and controls are on the same page. Models with
  no G-code yet say "Not sliced" where they're listed (Jobs, projects, a
  group's library, the job page) and offer Slice (the Slice page with the
  job's models and settings).
- **Recent slices, compared:** the browser remembers the last slices
  (10 and 1 GB of G-code by default, adjustable; IndexedDB), each with what
  it was made from and its G-code. When the settings, models and plates
  match one of them exactly, Slice becomes **Show slice** and opens it
  without slicing again (a setting changed back and forth costs nothing),
  and a remembered slice opens without downloading its G-code again.
  **Compare** puts the slice on screen next to another: the settings that
  differ, time, filament and layers (time per feature too), and the
  toolpaths matched by height, either overlaid (grey where both slices
  have the same path, amber and blue where only one has it) or side by side
  with one camera. **Compare with…** on a job's page does the same with any
  other sliced job you can see, other slices of the same model first.
- **Compute:** each slice runs either on the server or in the browser
  (WebAssembly, Web Worker, multithreaded when the page is cross-origin
  isolated). A browser slice uploads its models with the job (or keeps
  them on the device), then its G-code.
- **Send from a desktop slicer:** FarmSlicer answers as an OctoPrint print
  host at `https://<farm>/api/octoprint`, with an API key. OrcaSlicer,
  PrusaSlicer and SuperSlicer can send a sliced plate straight to it.
  "Upload" makes a job, and "Upload and print" also queues the plate. For
  Bambu printers in OrcaSlicer, turn on "Use 3rd-party print host" and "Use
  3MF instead of G-code" in the printer's settings. The upload dialog's
  folder picks the group the job is charged to (a group's name or path;
  empty = a personal job).
- **AI agents (MCP):** an MCP server at `https://<farm>/api/mcp`
  (Streamable HTTP, API key only) gives agents such as Claude Code tools
  for printers (and a look through their cameras), jobs, the queue, prints
  and projects. Each tool is a call to the REST API with the agent's key, so
  it can do what the key can do and nothing more. Claude Code: `claude mcp
  add --transport http farmslicer https://<farm>/api/mcp --header
  "Authorization: Bearer fsk_…"`.
  An agent built into the browser gets the same tools from the signed-in
  page through WebMCP (`document.modelContext`, where the browser has it),
  acting as that account.
- **Printers:** five kinds, each on the LAN (see [Printers](#printers)):
  Bambu Lab, Klipper (Moonraker), OctoPrint, Prusa (PrusaLink) and Elegoo
  Centauri Carbon (SDCP). Discovery, live status (state, progress,
  temperatures, errors; AMS trays on Bambu printers, with specialty-spool
  protection), sending prints and
  following them to the end, pause/resume/stop, speed, pre-heating, cameras
  and pictures of prints started elsewhere, as far as each protocol allows.
  Server slices for Bambu printers come out as a `.gcode.3mf` with a rendered
  thumbnail, for the others as plain G-code with the thumbnails their
  firmware wants; sliced files from other slicers (`.gcode.3mf` or `.gcode`)
  can be uploaded and sent too.
- **Specialty spools:** filaments such as Glow, Silk, Marble, Sparkle,
  Galaxy, Wood, Metal, Translucent, Aero and CF/GF-filled composites are
  auto-detected as specialty; anyone who may change a printer's equipment can
  also click a loaded spool on its printer card to mark a reserved or personal
  spool as specialty (with a short note) or override auto-detection for that
  spool. No automatic path ever chooses a specialty spool — not AMS tray
  suggestions, default `ams_mapping`, the print queue, send modes, dual-nozzle
  side voting for ordinary filaments, Slice page defaults/retargeting, or MCP
  tools. Printing from a specialty spool requires selecting it explicitly and
  confirming (`ams_mapping` naming the slot plus `allow_specialty: true` over
  the API).
- **Filament inventory:** stock per filament and colour, one main stock and
  as many others as people want to run themselves. Spools with an RFID tag are
  followed by themselves; other spools once someone says where they are.
  Prints take what they used off their spools. Unopened spools are counted, or
  numbered with a printed QR label. What runs low (by a minimum, or by how
  fast it's used) shows a banner to the people who restock, and becomes an
  order per supplier to buy from links, email, or print; what arrives goes
  into stock.
- **Farm floor:** a Guide page (how to slice or export, send, and look after
  plates, plus the farm's own notes); filament cost estimates (site price table); printer areas; print rules per group (max time, allowed
  materials; inherited, with a site default) whose violations wait for an
  admin or group manager to approve; equipment problem reports; pre-heating
  an idle printer for a loaded filament.
- **G-code safety:** nothing reaches a printer unchecked, whoever sliced it.
  Every plate's G-code is read in its firmware's own syntax and run through
  a model of the printer: moves against its bed and height, temperatures
  against the filament (however they're set: `M104`, Klipper's
  `SET_HEATER_TEMPERATURE`, macro parameters), heaters left idle, dwells,
  firmware hazards (endstops off, settings saved, a faked position),
  filament per tool, print time. Bambu printers' G-code is also held to
  what Bambu's own G-code does (commands, arguments and values harvested
  from OrcaSlicer's and BambuStudio's profiles); other makes' geometry comes
  from their OrcaSlicer profiles. Lines a printer might read differently
  block a plate; anything unusual waits for an admin. Packages are refused
  when their zip is ambiguous or their G-code was changed after slicing;
  per-job overrides can't carry G-code; print rules, quotas and costs use
  the G-code's own time and filament when a file understates them. Custom
  G-code (uploads, settings beyond the Slice page's, anything the check
  held) that fails its check, fails on the printer or makes it raise an
  error is logged against whoever it came from; admins see it per user on
  the Users page. See `plans/gcode-safety.md`.
- **Cameras:** live view on demand, one upstream feed per printer however
  many watch; Bambu X1/H2-class (RTSPS) passed through as H.264 for the
  browser to decode, A1/P1 (JPEG over TLS), Klipper and OctoPrint webcams
  and the Centauri Carbon (MJPEG, or snapshots) as JPEG frames. No ffmpeg,
  and printer credentials never leave the server process. Scripts and agents
  can ask for a single picture instead: always a fresh one, or an error.
- **Videos of prints:** Bambu printers record what they print. On a
  print's page, you can watch or download the full recording or its
  timelapse. While a print is running, the live camera and the recording
  share one player. Drag the time bar back to see what happened earlier
  while the live view stays in the corner. The last few minutes aren't
  there yet, because the printer saves recordings about 5 minutes at a time.
  You can zoom the live view and save a snapshot of it.
  The printer keeps a recording in many files; it's served as one MP4 with
  byte ranges, read from the printer as it's watched and not stored on the
  server (nothing is fetched until someone asks).
- **Layers printed over air:** FarmSlicer finds layers printed over air, with
  no part or support underneath, and marks them on the recording's time bar.
  A finished print's recording opens just before the first one, with buttons
  underneath to jump to them.
- **Video and layers together:** a print's page shows its video, the layer
  view that follows the printer, or both side by side. A printer's camera
  window has the same switch while it prints.
- **Compare with the model:** on the Bambu Lab X1 Carbon and H2D, you can
  overlay the sliced 3D model on the video, matched to the camera's position
  and lens. Drag the handle at the right edge of the video to reveal the
  model, with what's left to print shown faintly above the printed layers. It
  appears on live video during a print (on printer cards, in the camera window,
  and on the print's page), and on recordings and timelapses. "Camera view"
  moves the 3D preview to the same angle. Individual printers vary slightly, so
  expect the overlay to be off by 1-2% of the picture's width.
- **Thumbnails:** rendered in software (no GPU), optionally with a group's
  label (e.g. a team number, from the `thumbnail_label` group setting) and
  logo.
- **People:** passkey accounts, nested groups with shared libraries and
  seasons, quotas, self-service joining through links, guest accounts.
- **Feedback:** a "Send feedback" button on every page (about a printer,
  slicing, the app, a bug, an idea; optionally a printer or job, and
  diagnostics: recent console messages, page, app version, window size).
  Errors are reported automatically: uncaught errors, unhandled
  rejections, `console.error` (the console itself is never filtered), page
  crashes (with the component stack), failed API requests (5xx and network
  failures) and failed slices on either engine. Repeats of the same error
  are one entry with a count, the accounts and app versions that hit it.
  Errors from before sign-in wait in the browser. Admins triage everything
  on the Feedback page (status, a note the reporter sees); everyone else
  sees their own reports there.
- **Updates:** a new version doesn't interrupt anyone: open pages pick it
  up when someone moves to another page or steps away (never mid-slice
  or with unsaved edits; a banner offers it sooner), the Slice page keeps
  its plate and settings across reloads, and "What's new" says what
  changed. The app's version is the commit it was built from.
- **Reports:** which of the Slice page's defaults people change (print
  quality, filament, nozzle, plate, supports, support materials, every
  Quick Setting), how often and to what, for admins (`/reports`).

License: FarmSlicer's own code is AGPL-3.0-or-later. Builds that include
libslic3r (the server, the Docker image, the browser engine) are AGPL-3.0,
since OrcaSlicer licenses libslic3r under version 3 without "or later". See
`NOTICE` for the details, `LICENSE` for the licence text and
`/THIRD-PARTY-NOTICES.txt` in the app (and `/app` in the image) for the
software FarmSlicer includes; every build generates it with
`node scripts/third-party-notices.mjs`. The name and logo aren't covered by the licence: `TRADEMARKS.md`
says what you can do with them (forks get their own name).

## Printers

| Protocol | Printers | Connection | Status | Control | Camera |
| --- | --- | --- | --- | --- | --- |
| Bambu Lab (LAN) | X1, P1, A1, H2, P2S, X2D | IP, serial number, LAN access code (LAN mode and Developer Mode on) | MQTT push, AMS trays | pause/resume/stop, speed levels, heat, AMS mapping, plate options | RTSPS (X1/H2), JPEG (A1/P1) |
| Klipper (Moonraker) | Voron, RatRig, Sovol, Qidi, Creality K1/K2, Elegoo Neptune 4, Snapmaker U1, ... | address (`host`, `host:port`, default 7125, or the web page's URL); API key only if Moonraker doesn't trust FarmSlicer | WebSocket push | pause/resume/stop, speed %, heat | Moonraker's webcam (MJPEG or snapshots) |
| OctoPrint | any printer behind OctoPrint 1.x or 2.0 | address (port 80 as on OctoPi, `:5000`, or a URL), API key | push socket | pause/resume/stop, speed %, heat | OctoPrint's webcam |
| Prusa (PrusaLink) | MK4/MK4S, MK3.5/3.9, MINI, XL, CORE One | address, PrusaLink password | polled | pause/resume/stop (no speed, heat or G-code over PrusaLink) | none |
| Elegoo Centauri Carbon (SDCP) | Centauri Carbon, Centauri | address (no password) | WebSocket push and polling | pause/resume/stop, speed presets, heat, levelling and timelapse options | MJPEG on 3031 |

- Discovery: Bambu printers over SSDP, Klipper/OctoPrint/PrusaLink over mDNS
  (Moonraker only with `[zeroconf]`), Centauri Carbons over SDCP's UDP
  broadcast. Multicast doesn't cross routers or Docker bridges: run the
  container with host networking to see printers; others are added by
  address.
- Non-Bambu printers print what they're sent: FarmSlicer lists the plate's
  filaments to load instead of mapping them to trays, and checks the
  sliced-for model and nozzle against the printer. A sliced project
  (`.gcode.3mf`, from FarmSlicer or OrcaSlicer) made for another make's
  printer is sent one plate at a time, as that plate's plain G-code.
- Prusa printers check the file's model, nozzle and filament themselves and
  ask on their screen when unsure; such a print waits "at the printer" until
  someone answers there.
- The Elegoo Centauri Carbon 2 speaks another protocol (MQTT) and isn't
  supported.
- What a Bambu printer's error codes mean comes from Bambu's server
  (`e.bambulab.com`, as in Bambu Studio and OrcaSlicer): the server asks for
  a printer model's table when one first reports, keeps it in
  `data/bambu-hms/`, and refreshes it weekly. The request names only the
  model type. Without internet access the printer card shows the code and a
  link to Bambu's help page instead of the text.
- What has been tried on real printers, and what only against simulators
  or fakes: [`issues/untested-printers.md`](issues/untested-printers.md).
- `tests/fake-*` hold a fake printer per protocol (and a Dockerfile for real
  OctoPrint with its Virtual Printer); `tests/*-e2e.mjs` drive them.

## Running it

Run the container image on 64-bit x86 Linux (Docker Desktop on an Intel or AMD
computer is fine for a try-out). `ghcr.io/cinderblock/farmslicer:stable` is the
newest [release](https://github.com/cinderblock/FarmSlicer/releases), and a
version such as `:0.1.0` stays on that one. `:latest` is newer than any release: every change on master, as
soon as its tests pass. Host networking lets it discover
printers (multicast doesn't cross Docker's bridge); without it, add
printers by address and publish the port (`-p 9337:9337`). Set
`FARMSLICER_ORIGINS` to the address people open it at, and put HTTPS in
front of it: passkeys, browser slicing, and notifications need it (except at
`localhost`, for a try-out).

```bash
docker run -d --name farmslicer --restart unless-stopped --network host \
  -e FARMSLICER_ORIGINS=https://farm.example.com \
  -v farmslicer_data:/app/data \
  ghcr.io/cinderblock/farmslicer:stable
```

Everything is kept in the `farmslicer_data` volume. Going back to an older
version doesn't undo an update's database changes, so before updating, stop
FarmSlicer and copy the volume:

```bash
docker stop farmslicer
docker run --rm -v farmslicer_data:/data -v "$PWD":/backup ubuntu \
  tar czf /backup/farmslicer-data.tar.gz -C /data .
```

Then pull the new image (`docker pull ghcr.io/cinderblock/farmslicer:stable`),
remove the old container (`docker rm farmslicer`), and start it again with the
first command.

The maintainer's own farm runs the same image from the ops repo on
`buildhost` (see [Deploying](#deploying)).

| Env var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `9337` | HTTP port |
| `HOST` | `0.0.0.0` | Listen address (`127.0.0.1` for a local-only test server) |
| `ORCA_RESOURCES_DIR` | `extern/OrcaSlicer/resources` | OrcaSlicer `resources/` tree (profiles, nozzle/flush tables) |
| `FARMSLICER_ORIGINS` | `http://localhost:9337,http://localhost:5173` | Comma-separated origins the UI is served from. The first one is canonical: its host is the WebAuthn relying-party ID (never change it once users have enrolled) and it is used in invite links. Must be HTTPS except for `localhost`. |
| `FARMSLICER_NO_AUTH` | unset | Development only: skip accounts, every request runs as the owner (local requests only once `FARMSLICER_LAN_HEADER` is set) |
| `FARMSLICER_LAN_HEADER` | unset | Turns on remote access (see "Remote access"): the header your reverse proxy sets to `1` on local-network requests. Requests without it count as from the internet. Unset: every request counts as local |
| `FARMSLICER_SOURCE_URL` | this repository at `{commit}` | Where the "Source code" link on every page points. The AGPL asks that people using FarmSlicer over a network be offered its source: if you run a modified version, set this to where your source is. `{commit}` becomes the commit the web app was built from |
| `RUST_LOG` | — | Log level |

Data (SQLite db, uploaded models, G-code) lives in `/app/data`.

### Accounts: passkeys only

There are no passwords and no secrets to configure.

- **First run**: the web UI asks whoever opens it to create the **owner**
  account by registering a passkey (Windows Hello, Touch ID, a phone, a
  security key). Do that promptly after deploying.
- **Adding users**: the owner or an admin creates the account on the Users
  page and gets a single-use **invite link** (valid 72 h); the invitee opens it
  and enrols their own passkey.
- **Roles** (Roles page): what an account may do is a set of permissions
  from its site role, plus a role in each group it belongs to. Built in:
  `owner` (fixed, everything), `admin` (everything but the owner), `user`
  (slice, print, own passkeys and API keys); in groups `manager`
  (everything there and below) and `member`. Admins make custom roles from
  the fixed permission list (`src/permissions.rs`), such as a "Printer
  admin" or a group "Approver". Nobody gives a permission they don't hold,
  or changes an account that has one they lack.
- **Suspending** an account (Users page) ends its sessions and stops its
  API keys until it's reinstated; its history stays.
- **Devices** (Account page): each signed-in session with its device and
  last use; sign one out or all others. Account managers see a person's
  sessions, passkeys and API keys (Users page, "Devices and keys") and
  revoke them, within the same rank rule.
- **Audit log** (`/audit`): who changed accounts, roles, groups, site
  settings and printer access, and what changed.
- **Folders** (the Library page, `?lib=me|<group>|user:<id>|shared|all&folder=`): each
  library (yours: what's charged to no group; a group's: what's charged
  to it) has a tree of folders. A folder holds only its own library's
  jobs and projects; moving an item to another group takes it out.
  Group folders are arranged by holders of the group's `folders`
  capability; anyone who can change an item files it. Deleting a folder
  moves its contents up a level. Libraries and folders shared with you
  open there too, under "Shared with you" (a folder from a library you
  don't otherwise see starts at that folder).
- **Sharing**: a job, project, folder (with everything below it) or a
  group's whole library, shared with a person, a group (its subgroups'
  members too) or, where public links are on, anyone with a link (the
  group setting "Public share links", inherited; the site setting
  `public_shares` is the default and covers personal jobs; a group's
  managers may turn them off, turning them on where they'd be off takes
  site settings rights). Levels: `view`, `use` (print, queue, download the model,
  re-slice) and `edit` (label, file); deleting, moving between groups and
  sharing stay with the owners. Public links (`/s/<code>`, reachable from
  the internet) show names, facts and plate pictures only.
- **Labels** (`/labels`, and the tag button in the Jobs, Projects,
  Printers and Groups lists, which filter by them; in the command
  palette, `label:name` or `label:"two words"`): personal labels (only
  their owner sees them; they go on anything the owner can see), group
  labels (made by holders of the group's `labels` capability, seen by its
  members and its subgroups') and site labels (`labels.manage`, everyone).
  Shared labels go on what you may change.
- **Printer access** (`/access`): rules for a printer, a pool, a printer
  model or every printer say whether someone (everyone, a person, a
  group's members, a site role, or holders of a **certification**) may
  print, must ask for approval, or may not. Read from the printer down to
  the site, top to bottom; the first match decides; no match = open. The
  person asking counts (for a queued plate, whoever queued it); "operate
  every printer" is exempt. Approvals come from anyone who approves
  prints, the printer's pool operators, or the rule's own approvers; send
  modes never send such a plate by themselves. Certifications (training
  sign-offs, optionally expiring) are given by holders of
  `certifications.grant`.
- **Signing in**: "Sign in with a passkey" (any passkey for this site), or by
  username to narrow it to that account's passkeys. Sessions are 30-day
  cookies.
- **More devices**: add passkeys on the Account page; the last one cannot be
  removed.
- **Lost everything**: every enrolment hands out a one-time **recovery code**
  (shown once, stored hashed). `/recover` takes username + code and enrols a
  new passkey. Without the code, an admin issues a new invite link for the
  account (the owner can only be re-enrolled by the owner).

Passkeys need a secure context: HTTPS, or `localhost` for development. The
relying-party ID is the host of the first `FARMSLICER_ORIGINS` entry.

Scripts and other machines authenticate with an **API key** created on the
Account page (shown once), sent as `Authorization: Bearer fsk_…` (or `X-Api-Key: fsk_…`). A key has the
permissions of the account that created it; revoke it there.
`tests/passkey-e2e.mjs` drives all of the above against a running server with
a software authenticator.

### Remote access

FarmSlicer is meant to sit on the local network. To let chosen people in
from the internet, put it behind a reverse proxy that knows which clients are
local, and have the proxy say so in a header that FarmSlicer is told about
with `FARMSLICER_LAN_HEADER`. A request counts as local only when that header
is exactly `1`; anything else, including a missing header, counts as from the
internet. Caddy, for example:

```caddy
farm.example.com {
    @local client_ip private_ranges
    handle @local {
        request_header X-FarmSlicer-LAN 1
        reverse_proxy farmslicer:9337
    }
    handle {
        request_header -X-FarmSlicer-LAN
        reverse_proxy farmslicer:9337
    }
}
```

The proxy must remove the header from internet requests, or a visitor could
send it themselves.

- **Who**: accounts an admin approved (the **Remote** checkbox on the Users
  page, or when creating the account). Nobody is approved by default, the
  owner included; only the owner can change the owner's approval. Guests
  can't be (they have no passkey).
- **How**: passkey sign-in only. An approved account's invite link works
  from the internet, so a new person can get a single link and enrol there.
  From the internet, a session counts only if it was made by a passkey
  ceremony (not a recovery code or guest code), and API keys are refused.
- **What stays local**: first-run setup, recovery codes, the group join flow
  and guest sign-in codes. Revoking approval takes effect on the next
  request.

Remote sign-ins are logged with the proxy's `X-Forwarded-For`.
`tests/remote-access-e2e.mjs` covers the rules.

### Groups, quotas and joining

All of this is configured at runtime in the web UI (Groups and Settings
pages); nothing is set through environment variables.

- **Groups** form a tree; a user can be in any number of them, each with a
  group role (`member`, `manager`, or a custom one). A role's permissions
  hold in its group and everything below it: managers run all of it
  (members, join links, settings, subgroups); admins run everything.
- **Jobs belong to a group** when the slicer picks one (the Slice page offers
  the groups you're an active member of), otherwise they are personal.
  A job is visible to its creator, to the group's members when the group's
  library is shared, to anyone managing the group, and to admins. A group's
  library splits its jobs by **season** (the `season_start` setting, e.g.
  `09-01` for a season that runs September to August).
- **Settings** are inherited down the tree unless a group sets its own:
  `season_start`, `shared_library` (default on), `allow_registration` (the
  join flow may create passkey accounts), `allow_guests`, `join_policy` (`open`, or `approval` by a
  manager). Per group only: `listed` (a button on the sign-in page; admins
  only) and `subgroups` (how joiners pick a child: from a list, or
  self-service by typing an identifier that must match a pattern; the child
  is created from a name template if it doesn't exist yet, optionally with
  its creator as manager).
- **Joining**: `/join/<code>` links (secret ones skip approval by default;
  public ones have a chosen, guessable code) or the sign-in page's buttons.
  The joiner walks down through subgroups if the group asks for it, then
  joins as their signed-in self, a new passkey account, or a **guest**.
- **Guest accounts** have no credential: a long-lived session cookie plus a
  one-time sign-in code for another device (each use hands out the next one).
  They can't create API keys, change printers or profiles, or create groups.
  Adding a passkey turns a guest into a full account.
- **Quotas** are optional rules `{metric, period, limit}`: `slices`,
  `filament_g`, `print_hours` (slicer estimates), `storage_mb`; per `day`,
  `week`, `month`, `season` or `total`. A new job must fit the user's own
  rules (per-user override, else the site default for their account kind),
  and for its group and every group above it, the per-member rules (a
  member's override, else the group's member or guest rules) and the shared
  pool. Group quotas are set by admins or managers of a parent group, never
  by the group's own managers.

### Projects, the queue and outcomes

Two views of the same records: what people need printed (projects) and
what the printers do next (the queue).

- **Outcomes**: the printer only knows "finished" or "failed", so people
  say how each print came out, per kind of part (3 brackets: 2 good, 1
  failed: warping). Prints the printer fails or stops are recorded failed
  on their own; finished ones wait on the Queue and Prints pages
  ("unchecked") unless the site counts them good (`finished_outcome`).
- **Projects** list parts and how many of each (items), each made from a
  job's part (Slice page: Project; a job's page: Add to a project; or the
  API). A job plate's parts count for those items, so every print's
  outcome moves the project along: good, failed, unchecked, printing,
  queued, and copies still needing a plate. A project becomes `printed` by
  itself when every part has enough good copies; `ready`, `shipped`,
  `on_hold` and `cancelled` are for people or ordering software.
  FarmSlicer keeps no customer records: a project carries the ordering
  tool's `client_ref` and `external_ref` (creating the same
  `external_ref` twice returns the first project).
- **The queue** holds plates waiting for a printer (one entry per print:
  "this plate 5 times" is five entries), ordered by the entry's priority,
  then its projects' priority and due date, then age; projects on hold
  wait. Each entry says which printers it fits (model, G-code check, a pin
  to one printer); a printer's **Send next** sends the first that fits.
  A print that never started puts its entry back; one that failed ends
  it (or queues the plate again, with `requeue_failed`). A project's
  missing copies are queued again with one button.
- **Auto-plating**: "Plate the missing parts" (a project's page) or
  "Plate missing parts" (the Queue page, every open project) makes a job
  of only the missing copies, each from its item's recipe (model,
  rotation, settings), packed by libslic3r's own arrange (the desktop
  app's; it keeps out of the bed's exclusion area) onto as few plates as
  fit, sliced on the server and queued. Parts share a job only when they
  slice with the same settings, and different projects share plates as
  the mixing rule allows (`none`, `group`: same group and client, `any`;
  site setting, or the pool's). Needs a server with libslic3r, and
  models kept on the server (not uploaded sliced files).
- **Send modes** (per printer, Queue page; admins and its operators):
  *by hand* (the default); *when the bed is cleared* (the next plate that
  fits goes out once the bed counts as clear: the printer's door opened
  and closed after the print (Bambu X1 / X1E / H2 / P2S; Klipper with a
  `gcode_button` or `filament_switch_sensor` named "door"), a Prusa set
  to READY on its screen, or the button on the Queue page or with a
  print's outcome); a start the printer refuses because its bed wasn't
  ready (objects detected, no plate, door open) puts the plate back in
  the queue, it isn't counted as failed; *YOLO* (the next plate goes out as soon as
  the printer is free, nobody asked; marked
  on the printer card; it goes on after failed prints too, as printers
  that check their bed refuse to start on one that isn't clear, and only
  after such a refusal it waits for the bed). Sends
  go out as whoever chose the mode, through the usual checks; a plate
  they refuse is skipped for ten minutes.
- **Integrations** (Integrations page): keys for ordering software reach
  one group's projects (optionally one client's: `client_ref`), with
  `projects:read`, `projects:write` (create projects, upload sliced
  files, set fulfillment status) and `usage:read`, and nothing else
  (not printers, not the queue); LAN only unless an admin lets that key
  in from outside (Integrations page; personal keys never are). Webhooks
  POST signed events (`print.started`, `print.finished`, `print.failed`,
  `print.approval_requested`, `print.outcome`, `item.completed`, `project.printed`,
  `project.status`): `X-FarmSlicer-Signature: sha256=<hex>` is the
  HMAC-SHA256 of `<X-FarmSlicer-Timestamp>.<body>` with the webhook's
  secret; failures are retried (1 min … 12 h) and logged. The usage
  report (`/api/usage/prints`) says what prints used per project
  (printer hours, grams by material, copies, cost estimate) for billing
  tools; FarmSlicer never invoices.
- **Notifications** (Account page): Web Push to the phones and computers
  people turn them on for, even with FarmSlicer closed: a print failed or
  was stopped (on by default for your own prints and the printers you
  operate), finished, or waits for your approval. Nothing to configure:
  the server makes its push key on first use, and pushes go out to the
  browsers' push services (needs the https address; on iPhone and iPad,
  FarmSlicer added to the Home Screen).
- **Pools** (Settings page, admins) are sets of printers with the people
  who run them. An operator sees the queue for their pools' printers in
  full, sends to them, controls their prints (anyone's) and records
  outcomes; queue entries can be kept to one pool. With no pools, admins
  run everything.

## Building

Each release has its complete source attached (`farmslicer-<version>-source.tar.xz`),
with OrcaSlicer and the C++ libraries' own archives; `SOURCE-BUNDLE.txt` in it
says how to build that.

Everything heavy is in the `Dockerfile` (five stages: OrcaSlicer deps →
libslic3r → frontend → Rust server → runtime). A cold build is about an hour on
a 24-core machine because OrcaSlicer's third-party deps (Boost, TBB, OCCT,
OpenVDB, CGAL, OpenCV, …) are built from source; the deps stage is cached by
layer, so iterating on FarmSlicer itself costs minutes.

```bash
docker build -t farmslicer .                  # all stages
docker build --target orca-deps -t farmslicer:deps .   # just the slow part, once
```

Native (non-Docker) builds follow the same steps as the Dockerfile; see
`CLAUDE.md` for the toolchain notes, including the Windows layout `build.rs`
expects. On a machine without the OrcaSlicer toolchain,
`FARMSLICER_SKIP_CXX=1` builds the server without libslic3r: a stub slicer
fails every server-side slice, and everything else (accounts, the API, browser
slicing) works. `FARMSLICER_SKIP_CXX=1 cargo check` typechecks.

### Tests

`cargo test` (with `FARMSLICER_SKIP_CXX=1` off the build box) runs the unit
tests. `tests/run-e2e.sh` (Linux: cargo, Node 22, curl) builds the stub server,
starts a throwaway instance per test on `localhost:9339` and runs every
`tests/*-e2e.mjs` against it; each test drives the HTTP API with a software
passkey authenticator (`tests/lib.mjs`).

Frontend only:

```bash
cd web && bun install && bun run dev      # Vite dev server, proxies /api and /wasm to :9337
FARMSLICER_DEV_API=http://localhost:9338 bun run dev   # …or to another server (a dev container, say)
node scripts/third-party-notices.mjs            # the notices the web build ships (needs web/node_modules)
cd web && bun run build                    # tsc + vite → dist/web
cd web && bun test                         # unit tests (the G-code parser, support materials, slicer warnings)
cd web && bun run lint                     # oxlint
```

### Browser engine (WebAssembly)

`wasm/` builds libslic3r with Emscripten into two variants: `st`
(single-threaded, works everywhere) and `mt` (pthreads + oneTBB, needs
`SharedArrayBuffer`, i.e. a cross-origin-isolated page; the server sends the
COOP/COEP headers). The output lands in `web/public/wasm/` with a
`manifest.json` the frontend reads.

```bash
bash wasm/toolchain/bootstrap.sh                  # emsdk + cmake + ninja (once)
bash wasm/toolchain/build-deps.sh all             # cross-compiled deps, single-threaded prefix
WASM_THREADS=1 bash wasm/toolchain/build-deps.sh all-mt   # ... and the pthreads prefix
bash wasm/build.sh                                # st + mt engines → web/public/wasm/
node wasm/test/smoke.mjs --variant st             # slice a test cube in Node
```

`wasm/build.sh` applies `wasm/patches/orca-wasm.patch` to the OrcaSlicer tree
while it runs and undoes it at the end. The native build can't use the patched
tree, so don't run the two at once (or point `ORCA_SRC_DIR` at a separate copy).
The dependency handling under `wasm/`
(find-modules, sequential-TBB shims, patch, toolchain scripts) is adapted from
[JoshTheDerf/orcaslicer-wasm](https://github.com/JoshTheDerf/orcaslicer-wasm)
by Joshua Bemenderfer, a fork of
[allanwrench28/orcaslicer-wasm](https://github.com/allanwrench28/orcaslicer-wasm)
by Allan Wrench (AGPL-3.0-or-later; `wasm/LICENSE.orcaslicer-wasm`,
`wasm/NOTICE.orcaslicer-wasm.md`); the engine bridge (`wasm/bridge/`) and
the slicing pipeline it shares with the server (`cxx/slice_core.cpp`) are
FarmSlicer's.

## Deploying

CI (`.github/workflows/build.yml`) typechecks, builds the WebAssembly engine,
builds the image and pushes `ghcr.io/cinderblock/farmslicer:<sha>` and
`:latest`. What runs on buildhost is pinned by digest in `OWNER/ops`
(`servers/buildhost/stacks/farmslicer/pin.json`). Renovate there moves the pin
to `:latest` once that image boots, which deploys it, so **a push to master
ships by itself**. To deploy sooner, paste the `pin.json` from the run summary.

## Releasing

A release is an image CI already built and tested on master, with a version
number (`.github/workflows/release.yml`). Nothing is rebuilt.

1. In one commit on master, set `version` in `Cargo.toml` (and run
   `cargo update --workspace` for `Cargo.lock`), and write
   `docs/releases/<version>.md`. What changed since the last release is in
   `web/src/changelog.ts`.
2. Wait for that commit's "Build image" run to pass. Then run the "Release"
   workflow by hand on master: it rehearses everything and publishes nothing.
3. Tag the commit: `git tag -a v<version> -m "FarmSlicer <version>"` and
   `git push origin v<version>`. The workflow checks the image again, tags it
   `:<version>`, and drafts a GitHub release with the notes and the complete
   source.
4. Read the draft and publish it. That moves `:stable` to it, unless a newer
   release exists.

Versions are [SemVer](https://semver.org/), and 0.x for now: a minor version may
change settings or the API, and its notes say so; a patch only fixes things. The
app itself still names its commit, not the version; the release says which commit
it was built from.

## API

Each farm serves this section at `/api.md`, and a short guide for AI agents at
`/llms.txt`. Requests take an API key from the Account page as
`Authorization: Bearer fsk_...`; bodies and answers are JSON (UTF-8) unless
noted.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | liveness |
| `GET /api/status` | server load + whether a browser engine is deployed |
| `GET /api/auth/status`, `POST /api/auth/{setup,login,recover}/{start,finish}`, `GET /api/auth/invite/{token}`, `POST /api/auth/invite/{token}/{start,finish}`, `POST /api/auth/logout` | passkey ceremonies and sessions (see Accounts) |
| `GET /api/me`, `GET/POST /api/me/passkeys…`, `GET/POST/DELETE /api/me/api-keys…`, `POST /api/me/recovery-code` | own account |
| `GET/POST /api/users`, `PUT/DELETE /api/users/{id}`, `POST /api/users/{id}/invite` | accounts (`users.view`; changes `users.manage`, only for accounts with no permission you lack): `{role, quotas, remote_access, suspended, suspend_reason}` |
| `GET/POST /api/roles`, `PUT/DELETE /api/roles/{id}` | roles and the permission lists (`{roles, capabilities: {site, group}}`, anyone signed in); custom roles `{name, scope: site\|group, description, caps}` (`roles.manage`; group roles need `groups.manage_all`); a role someone holds can't be deleted |
| `GET /api/printer-access`, `GET /api/printer-access/mine`, `POST /api/printer-access/rules`, `PUT/DELETE /api/printer-access/rules/{id}`, `PUT /api/printer-access/order` | printer access rules (`printers.manage`; reading also `certifications.grant`): `{target_kind: printer\|pool\|model\|site, target_id, who: {kind: everyone\|user\|group\|role\|certified, id}, effect: allow\|approve\|deny, approvers, note}` (a user by id or username); `mine`: where the caller stands per printer, and their certifications. Job targets carry `access` per printer, queue fits `needs_approval` |
| `GET/POST /api/folders`, `PUT/DELETE /api/folders/{id}`, `PUT /api/folders/items` | folders of the libraries the caller sees, the libraries, and where items are filed (`items: {job\|project: {id: folder}}`); `{name, parent_id, library: user\|group, group_id}`; rename/move `{name, parent_id}`; file `{kind, item_id, folder_id}` (null = the top) |
| `GET /api/me/sessions`, `DELETE /api/me/sessions/{id}`, `POST /api/me/sessions/sign-out-others` | your sessions (`id` = the start of the token's hash, `device`, `last_seen`, `current`); sign one or all others out |
| `GET /api/users/{id}/access`, `DELETE /api/users/{id}/sessions[/{sid}]`, `DELETE /api/users/{id}/passkeys/{pid}`, `DELETE /api/users/{id}/api-keys/{kid}` | a person's sessions, passkeys and API keys, and revoking them (`users.manage`; nobody removes their own only passkey here) |
| `GET/POST /api/shares?kind=&id=`, `DELETE /api/shares/{id}`, `GET /api/shares/mine` | shares of a target (its owners) `{kind: job\|project\|folder\|library, target_id, with: {kind: user\|group\|link, id}, level: view\|use\|edit, expires_days}` (sharing again changes the level); what's shared with the caller; the person it's shared with may drop it |
| `GET /api/public/shares/{code}`, `…/jobs/{job}/thumbnail?plate=` | a public link's names, facts and plate pictures (no account; open from the internet; 404 when links are off) |
| `GET/POST /api/labels`, `PUT/DELETE /api/labels/{id}`, `PUT /api/labels/{id}/items` | labels the caller sees and what they're on (`links: {job\|project\|printer\|group: {id: [label]}}`, only items the caller sees); `{name, color, scope: user\|group\|site, group_id}`; `{kind, target_id, on}` puts one on or takes it off |
| `POST /api/certifications`, `PUT/DELETE /api/certifications/{id}`, `POST /api/certifications/{id}/holders`, `DELETE /api/certifications/{id}/holders/{user_id}` | certifications `{name, description, valid_days}` (`printers.manage`; one a rule names can't be deleted); sign someone off `{username, valid_days, note}` or take it back (`certifications.grant`) |
| `GET /api/audit?actor=&action=<prefix>&target_kind=&target=&before=&limit=` | the audit log, newest first, `next_before` for the next page (`audit.view`) |
| `GET /api/profiles/machine-models`, `/machines`, `/processes?machine=`, `/filaments?machine=` | OrcaSlicer profile catalogue; `machine` is a preset's full name with its nozzle, such as `Bambu Lab X1 Carbon 0.4 nozzle` (a printer's `machine_preset`), and an unknown one is a 400 with suggestions; a machine's filaments say what each is (`material`, `support`, `soluble`, `tray_material` as printers name it, `specialty`, `price_per_kg`) |
| `GET /api/profiles/resolve?machine=&process=&filament=` | merged config JSON (what the engines slice with) |
| `GET /api/profiles/resolve-single?name=` | one profile with inheritance resolved |
| `POST /api/nozzle-plan` | `{machine, process, filaments, overrides, printer_id}` → `{plan}`: on dual-nozzle printers the nozzle each filament would get and why (`null` elsewhere, or when the printer leaves it to the slicer) |
| `GET/POST /api/printers`, `PATCH/DELETE /api/printers/{id}` | printers (changes: admins). `machine_preset` is the machine preset to slice with (`machine_profile` is only the model). The access code is write-only: responses carry `access_code_set`. `nozzle_priority` (dual-nozzle printers): `support-right` (default, also `""`), `support-left`, `slicer` |
| `POST /api/printers/{id}/equipment` | the plate or nozzle was swapped: `{plate_type, nozzle_diameter}` (either). Who may is the site setting `equipment_editors`: `operators` (default: `printers.operate` and the printer's pool operators), `printers` (anyone who may print on it) or `managers`; printers carry `can_set_equipment`. A nozzle the printer reports (Bambu, Klipper, PrusaLink; `nozzle_reported`) is recorded by itself and can't be set |
| `GET /api/printers/{id}/trays/specialty`, `PUT/DELETE /api/printers/{id}/trays/{slot}/specialty` | per-slot specialty spool overrides (same permission as `/equipment`, audited as `printer.tray_specialty`): `PUT` `{specialty: true\|false\|null, note?}` marks a tray specialty with an optional note, overrides an auto-detected specialty spool to ordinary (bound to the loaded spool so swapping in another specialty spool re-engages protection), or clears the override; `DELETE` reverts to auto-detection. Live statuses carry `specialty`, `specialty_source` (`auto`\|`manual`\|`override`), and `specialty_reason` on each tray |
| `GET /api/inventory`, `/alerts`, `/catalog`, `/usage?days=` | filament stocks, filaments, levels (on hand, on order, use per day, days left, what to order) and trays with an unknown spool; what the caller's stocks should order; Bambu's colours by name; what was used. Prices only for people who run a stock |
| `PUT /api/inventory/counts`, `/levels`, `/settings`, `POST /api/inventory/receive`, `/move` | (a stock's managers, `inventory.manage`) `{stock_id, counts: [{filament_id \| catalog: {filament_id, color}, unopened}]}`; `{stock_id, filament_id, min_spools, target_spools}`; `{lead_days, cover_days}` (`inventory.manage`); new spools `{stock_id, filament_id, spools, labelled}`; `{from, to, filament_id, spools}` |
| `POST /api/inventory/filaments`, `PATCH /api/inventory/filaments/{id}`, `POST /api/inventory/stocks`, `PATCH/DELETE /api/inventory/stocks/{id}` | what one can buy (supplier, link, price; `all_colors` for its whole line); stocks, their managers and home printers (`inventory.manage`) |
| `GET /api/inventory/spools?state=`, `GET/PATCH /api/inventory/spools/{id}`, `POST /api/inventory/spools/{id}/unload`, `POST /api/inventory/load` | spools known one by one, with their log; `{remaining_g, stock_id, filament_id, place, note, gone}`; say which spool is in a tray: `{printer_id, slot, spool_id}` or `{printer_id, slot, filament_id, stock_id, from_unopened, remaining_g}` (whoever may set the printer's equipment) |
| `GET/POST /api/inventory/orders`, `POST /api/inventory/orders/prepare`, `GET/PATCH/DELETE /api/inventory/orders/{id}`, `POST /api/inventory/orders/{id}/receive` | refill orders: `prepare` `{stock_id}` drafts one per supplier for all that's low; `{supplier, note, lines, status}` (draft → ordered → received, or cancelled); `{lines: [{line_id, spools, labelled}]}` puts what arrived in stock |
| `GET /api/printers/status`, `GET /api/printers/events` | live status of connected printers (with specialty tray state applied); the same as server-sent `status` events |
| `GET /api/printer-protocols` | the protocols FarmSlicer speaks, what each can do (`capabilities`) and its connection fields |
| `GET /api/printers/{id}/report` | the driver's raw view of the printer: Bambu's merged MQTT report, Klipper's objects, ... (admins) |
| `GET /api/printers/{id}/camera` (WebSocket) | live camera: H.264 access units for X1/H2-class printers (decoded in the browser with WebCodecs), JPEG frames for the rest; `{"type":"error"}` says why when there is none |
| `GET /api/printers/{id}/snapshot` | a fresh, full-resolution JPEG from the printer's camera, with the time it was taken (UTC) in `X-Taken-At`. Never an old or blank picture: 502 with the reason if no usable one arrives within 20 seconds, 404 if the printer has no camera |
| `POST /api/printers/{id}/control` | `{action: pause\|resume\|stop\|speed, level \| percent}` on whatever the printer runs (admins) |
| `GET/PUT/DELETE /api/groups/{id}/logo`, `GET /api/groups/{id}/overlay`, `GET /api/groups/{id}/overlay/logo` | a group's thumbnail logo (managers set it; PNG/JPEG, stored ≤ 256 px); the label and logo its jobs get |
| `POST /api/uploads` (multipart `file`, optional `group_id`) | a sliced `.gcode.3mf` or `.gcode` becomes a finished, sendable job (what it needs is read from the slicer's comments); its G-code is checked at once (each plate's `check` in `package_json`). 400 for ambiguous archives or G-code changed after slicing; 403 where uploads are denied |
| `GET /api/octoprint/api/version`, `POST /api/octoprint/api/files/local` (multipart `file`, `print`, `plateindex`) | OctoPrint's upload API for desktop slicers (key in `X-Api-Key`): the file becomes a job as with `/api/uploads`; `print=true` also queues the plate `plateindex` names (else every plate); `path` (the dialog's folder) names a group the uploader can charge, by path (`Parent/Group`) or a name only one group has, empty = personal, unknown = 400 listing the groups. Errors are plain text |
| `POST /api/mcp` | MCP (Streamable HTTP, stateless, JSON answers; GET/DELETE 405): JSON-RPC `initialize`, `ping`, `tools/list`, `tools/call`. API keys only, not session cookies. Tools: whoami, list_printers, get_printer_snapshot (a camera picture, as image content), list_jobs, get_job, list_queue, queue_plates, cancel_queue_entry, list_prints, control_print, list_projects, get_project, create_project, add_project_item; an integration key sees only those its routes allow |
| `GET /api/mcp/tools`, `POST /api/mcp/call` (`{name, arguments}`) | the same tools for the signed-in web app (WebMCP, `web/src/webmcp.ts`): the list, and one call's tools/call result. The call takes JSON only and refuses `Sec-Fetch-Site: cross-site`/`same-site` |
| `GET /api/jobs/{id}/thumbnail?plate=`, `GET /api/jobs/{id}/targets?plate=` | plate preview; every printer with fit, availability, its capabilities and (Bambu) a suggested AMS mapping, plus the plate's `gcode_check`, `blocked` and `needs_review` findings. `ams_mapping` has a tray per filament (index = filament id - 1; tray = AMS unit x 4 + place in it, both from 0; 128 and up = AMS HT, 254/255 = external spool, -1 = none), and `ams_mapping_why` says how well each suits. Go by `gcode_check`'s own `time_sec`, `grams`, and `filament_g` (by filament id, from 1); its `stats` are the check's raw simulation (by tool, from 0), purge lines included |
| `POST /api/jobs/{id}/print` | `{printer_id, plate, ams_mapping, options, ignore_mapping_problems, acknowledge_review, allow_specialty}`: upload and start. `options` (as the printer's `capabilities.print_options` allow): `bed_leveling`, `flow_calibration`, and `vibration_calibration` are on unless you send `false`; `timelapse` and `layer_inspect` are off unless you send `true`. The answer's `options` are the ones used. Without `ams_mapping`, the suggested one is used. 409 when the plate's G-code is blocked; findings that need review make a member's print wait for an admin, and an admin's send needs `acknowledge_review`. Specialty trays are never auto-suggested; mapping a specialty slot requires naming it in `ams_mapping` **and** passing `allow_specialty: true` (otherwise 409 with `specialty_slots`, even with `ignore_mapping_problems: true`) |
| `GET /api/prints?printer=&active=1&pending=1&unchecked=1`, `GET /api/prints/{id}`, `POST /api/prints/{id}/control` | print history and status (each print's `lines`: what it holds, one per kind of part, and `outcome`; a single one that's printing also has `layer_age`: `[layer, seconds on it so far]`); pause/resume/stop/speed as the printer allows (sender, group managers, admins) |
| `GET /api/prints/{id}/videos`, `GET /api/prints/{id}/videos/{key}?v=&download=1` | the videos the print's printer still has of it (Bambu): `recording` and `timelapse`, each with its `url`, and `layers` (`[layer, Unix seconds]`: when each layer began); the video itself, with byte ranges (whoever can see the print) |
| `POST /api/prints/{id}/outcome`, `GET /api/outcome-reasons` | how an ended print came out: `{all: "good"\|"failed", reason, note}` or `{lines: [{line, good, failed, reason}]}`, every copy accounted for; prints the printer fails or stops are recorded failed automatically, finished ones stay unchecked unless the site setting `finished_outcome` is `good` |
| `POST /api/prints/{id}/approve`, `POST /api/prints/{id}/reject` | decide a print that broke the print rules (admins, the group's managers) or whose G-code needs review (`safety_review`: admins only); `{ignore_mapping_problems, allow_specialty}` if a mapped tray changed or became specialty meanwhile; the requester may withdraw |
| `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/{id}` | projects (`?status=active\|open,...&client_ref=&external_ref=&q=`), each with `summary` and, singly, its `items` (progress: `good`, `failed`, `unchecked`, `printing`, `queued`, `missing`, `done`) and the job plates carrying them; create with `{name, group_id, client_ref, external_ref, due_at, priority, notes, items: [{name, quantity} \| {job_id, model \| part, quantity}]}` (200 with the existing project for a known `external_ref`) |
| `POST /api/projects/{id}/status` | `{status: open\|ready\|shipped\|on_hold\|cancelled, note}` (`printed` is set when every item is done) |
| `POST /api/projects/{id}/items`, `PATCH/DELETE /api/projects/{id}/items/{item}`, `POST /api/projects/{id}/items/{item}/reprint` | items; queue a plate carrying the item as often as its missing copies need |
| `POST /api/projects/{id}/jobs`, `DELETE /api/projects/{id}/jobs/{job}`, `GET /api/jobs/{id}/parts` | count a job's parts for the project's items (`items: [{model \| part, item_id \| name, quantity}]`, omitted = each part a new item); a job's parts and what they count for. `POST /api/jobs` takes `project` (`{project_id \| new: {name, ...}, items}`) to do the same as it creates the job |
| `GET/POST /api/queue`, `PATCH/DELETE /api/queue/{id}`, `POST /api/queue/{id}/send`, `POST /api/printers/{id}/send-next` | the queue (`?status=queued\|sent\|done&printer=`: entries in order, each with `fits` per printer, and per printer the entry it would take `next`); queue `{job_id, plate \| plates, count, priority, printer_id, note}`; change priority (`position: "top"`), pin, note; send one entry, or a printer's next (admins, the printer's operators) |
| `GET/POST /api/pools`, `PATCH/DELETE /api/pools/{id}` | printer pools (admins; operators see their own): `{name, printer_ids, operator_ids, settings: {mixing: none\|group\|any}}` |
| `POST /api/projects/{id}/autoplate`, `POST /api/queue/autoplate` | plates for missing copies (`{items, spacing}`; farm-wide `{pool_id, spacing}`: admins, operators): `{jobs: [{job_id, plates, copies, projects, queued}], skipped}` |
| `POST /api/printers/{id}/send-mode`, `POST /api/printers/{id}/bed-clear` | how a printer takes the queue (`{mode: manual\|confirm\|yolo, acknowledge}`; YOLO needs `acknowledge: true`); the bed is clear. Printers carry `dispatch` (`send_mode`, `waiting_for: "bed"`) |
| `GET/POST /api/integrations/keys`, `DELETE /api/integrations/keys/{id}`, `POST /api/integrations/keys/{id}/remote` | integration keys (admins; managers for their groups): `{name, group_id, client_ref, permissions: [projects:read, projects:write, usage:read]}`, the key returned once; `remote: {allowed}` (admins) lets one be used from the internet, still only to its scoped routes |
| `GET/POST /api/integrations/webhooks`, `PATCH/DELETE /api/integrations/webhooks/{id}`, `GET …/{id}/deliveries`, `POST …/{id}/test`, `POST /api/integrations/deliveries/{id}/retry` | webhooks (admins): `{url, events: ["*"] \| [...], group_id, description, enabled, rotate_secret}` (the secret returned once), their delivery log |
| `GET/PUT /api/me/notifications`, `POST /api/me/notifications/subscriptions`, `DELETE /api/me/notifications/subscriptions/{id}`, `POST /api/me/notifications/test` | your notifications: the server's push key, the events and relations you can choose, `prefs` (`{event: [mine\|operated\|managed\|all]}`) and your devices; subscribe this browser (`PushSubscription.toJSON()`, endpoints must be a known push service), forget one, send a test |
| `GET /api/usage/prints?group=&client_ref=&project=&from=&to=` | what prints that ended in the period used, per project and in total: prints, printer hours, grams by material, good/failed copies, estimated cost (admins, a group's managers, keys with `usage:read`) |
| `POST /api/printers/{id}/reports`, `GET /api/printer-reports?open=1`, `POST /api/printer-reports/{id}/resolve` | equipment problem reports (anyone reports; admins see all and resolve) |
| `POST /api/printers/{id}/preheat` (`{slot}` or `{material}`), `POST /api/printers/{id}/cooldown` | heat an idle printer for a tray's filament or a material, or cool it |
| `GET /api/printers/{id}/thumbnail` | picture of the job the printer runs or ran (fetched from the printer for prints started elsewhere) |
| `GET /api/guide` | the Guide page's farm notes (site setting `guide_notes`), default print rules, G-code limits and upload policy |
| `GET /api/prices` | currency and filament price per kg; jobs, prints and targets carry `estimated_cost` |
| `GET /api/discovery` | printers seen on the LAN, each with the protocol and address to add it with |
| `GET/POST/PUT/DELETE /api/custom-profiles[/{id}]` | saved setting overrides (members: only the Slice page's settings; nobody: `post_process`) |
| `GET /api/jobs?group=&mine=1` | visible jobs with status, progress, step message, warnings, `source`, creator, group |
| `POST /api/jobs` (multipart) | `model` (repeatable) + profile names (`machine`, `process`, `filament` (repeatable: filament 1, 2, ...; `support_filament` / `support_interface_filament` in the overrides pick among them), `overrides`, `bed_type`, `color`, `printer_id`, `routing`). `source=server` slices here, `source=browser` in the browser. Every job keeps its models so it can be sliced again; a browser job may instead name models kept in the browser (`local_models`: `[{"name", "bytes", "sha256"}]`). Optional `group_id`; optional `plates` (`{"plates": [{"objects": [{"model": 0, "placement": {"rotation": [3x3 row-major], "offset": [dx, dy]}}]}, ...]}`: per plate, per part, the rotation applied to the model as loaded and its bounding-box centre relative to the bed centre in mm; every model on some plate, no plate empty, at most 50; a job's only part may go without a placement (centred as loaded); `plate` with one bare plate, or `placement` alone for one model, still work); several plates always slice into a package; the answer is the job (its `id`), without the merged `config_json` for a server slice (`GET /api/jobs/{id}` has it); optional `proposed` (what the page defaulted to, JSON); 429 when a quota is used up |
| `GET /api/jobs/{id}` | one job with its `models` (name, bytes, sha256, `stored`), `inputs` (what it was made from) and `plates` (`plate` too, the only one, when there is just one); its time and filament are totals over every plate, each plate's own in `package_json` |
| `PUT /api/jobs/{id}` | move a job to another group (`group_id`, null = personal) |
| `DELETE /api/jobs/{id}`, `POST /api/jobs/delete` `{ids}` | delete jobs with their files (creator, group managers, admins); refused while slicing or while a print still needs the package. The bulk form answers `{deleted, refused: [{id, error}]}` |
| `GET /api/jobs/{id}/model`, `GET /api/jobs/{id}/models/{idx}` | the job's (first, or idx-th) source model; 404 when it stayed in a browser |
| `GET /api/jobs/{id}/gcode?plate=` | the job's G-code for the preview (plate N of a `.gcode.3mf`, default the first; the plain file when there is one), streamed; gzip when accepted (a package's plate is sent as the archive's own deflate stream); `X-Gcode-Bytes` = uncompressed size |
| `GET /api/jobs/{id}/live` | a server slice's live view as it's made: each object step's geometry (outlines, walls, infill, supports), length-prefixed binary frames, until the slice ends; 204 when nothing is slicing (format: `plans/live-slice-preview.md`) |
| `POST /api/jobs/{id}/progress` | browser engine progress tick |
| `POST /api/jobs/{id}/result` (multipart `gcode`, stats, optional `package`) | browser engine result upload (the `.gcode.3mf` makes the job sendable) |
| `POST /api/jobs/{id}/fail`, `POST /api/jobs/{id}/cancel` | browser failure / cancel either kind |
| `GET /api/slices?group=&mine=1`, `GET /api/slices/{id}/download` | slice library, G-code download |
| `GET/POST /api/groups`, `GET/PUT/DELETE /api/groups/{id}` | groups (settings, quotas, moving) |
| `GET/POST /api/groups/{id}/members`, `PUT/DELETE /api/groups/{id}/members/{user}` | members, approval, per-member quotas, leaving |
| `GET /api/groups/{id}/library`, `GET /api/groups/{id}/usage` | the group's jobs by season; quota usage |
| `GET/POST /api/groups/{id}/links`, `PUT/DELETE /api/groups/{id}/links/{link}` | join links |
| `POST /api/join/resolve`, `/api/join/finish`, `/api/join/register/{start,finish}`, `/api/join/guest` | the join flow |
| `POST /api/auth/guest/signin` | guest sign-in with a one-time code |
| `GET /api/gcode-incidents?user=&limit=` | custom G-code that failed its check or a print, newest first, with whose it was and who sent it (admins); `GET /api/users` carries each user's `gcode_incidents` count |
| `POST /api/feedback` | a report: `{kind: printer\|slicer\|app\|bug\|idea\|other, message, printer_id?, job_id?, page_url?, version?, context?}` (message ≤ 5000 characters; 10 per account, then one a minute) |
| `POST /api/feedback/errors` | automatic error reports from the browser: `{reports: [{source: window\|promise\|console\|react\|api\|resource, message, stack?, url?, version?, count?, kind?, context?}]}`, at most 20 per request; fields are truncated, and each account may send 60, then one every 10 s (429 with `retry_after_secs`). Deduplicated by fingerprint (source + message + first stack frame, ids, numbers, line numbers and asset hashes left out) |
| `GET /api/feedback?automatic=1\|0&kind=&status=&mine=1&limit=`, `GET /api/feedback/counts`, `GET /api/feedback/{id}` | admins: every report and error (with who hit it, in which version); others: their own reports and their own occurrences of errors they hit. `status=open` = new or acknowledged |
| `PUT /api/feedback/{id}` (`{status: new\|acknowledged\|resolved\|wont_fix, admin_note}`), `DELETE /api/feedback/{id}` | triage (admins). A resolved error that happens again is new again |
| `GET /api/reports/defaults?days=` | which of the Slice page's defaults jobs changed, how often and to what (admins; `days=0`: all) |
| `GET /api/me/usage`, `GET/PUT /api/settings` | own quota usage; site-wide settings (admins), including `uploads` (allow / review / deny) and `gcode_limits` |

## Repository layout

Each file in more detail: [docs/architecture.md](docs/architecture.md).

```
src/            Rust server: main.rs, server.rs (HTTP + jobs), db.rs (SQLite),
                auth.rs + auth_api.rs (passkeys, sessions, users),
                groups.rs + groups_api.rs (groups, visibility, settings),
                join_api.rs (join links, guests), quota.rs,
                profiles.rs (OrcaSlicer profile inheritance), progress.rs,
                config_policy.rs (what overrides may set),
                placement.rs (where the part sits on the bed), safety.rs +
                gcode/ (the G-code check and its generated data),
                slicer.rs (cxx bridge declaration + stub),
                printer/ (protocols, capabilities, status, the link hub),
                bambu/, moonraker/, octoprint/, prusalink/, sdcp/ (drivers),
                printing.rs + prints_api.rs (sending, tracking),
                specialty.rs + db/specialty.rs (specialty spool detection & overrides),
                inventory.rs + inventory_api.rs + db/inventory.rs (filament stock and orders),
                outcomes.rs + db/outcomes.rs (how prints came out),
                projects.rs + projects_api.rs + db/projects.rs (projects),
                queue.rs + queue_api.rs + db/queue.rs (the print queue),
                pools.rs + db/pools.rs (printer pools, operators),
                dispatch.rs + db/dispatch.rs (printers taking the queue),
                autoplate.rs (plates for missing copies, libslic3r's arrange),
                integration.rs (integration keys, usage), webhooks.rs +
                db/webhooks.rs (signed event delivery),
                events.rs (what happened, for webhooks and notifications),
                notifications.rs + db/notifications.rs (Web Push),
                preview_api.rs (a job's G-code for the preview),
                package/ (.gcode.3mf and G-code readers), camera/,
                discovery/ (SSDP, mDNS, SDCP), feedback.rs +
                feedback_api.rs + db/feedback.rs (reports, error reports),
                reports_api.rs (defaults people change)
cxx/            slice_core.{hpp,cpp}: the libslic3r pipeline shared by both
                engines; slicer_bridge.cpp: cxx glue; nanosvg_impl.cpp and
                color_space_shim.cpp (what upstream keeps in GUI code)
wasm/           Emscripten superbuild + C bridge for the browser engine
web/            React frontend (Vite, Bun); web/src/engine/ = browser engine client + worker;
                web/src/components/viewer/ = the Slice page's 3D view (bed, parts, gizmos,
                plate layout, overhangs); web/src/supports.ts = support materials;
                web/src/localModels.ts = models kept in the browser (IndexedDB);
                web/src/sliceHistory.ts + sliceCache.ts = recent slices kept in the browser;
                web/src/components/preview/ = the G-code preview (parser + worker, renderer);
                web/src/errorReporting.ts = automatic error reports, console ring buffer;
                web/public/manifest.webmanifest + sw.js + icons = installable app
                (the service worker caches nothing; web/src/serviceWorker.ts registers it);
                web/test/ and web/src/*.test.ts = bun unit tests
extern/OrcaSlicer   git submodule, pinned to a release tag (v2.4.2)
docker/         CMake stubs used only by the headless image build
tests/          API end-to-end tests (run-e2e.sh), their shared helpers, and a
                fake printer per protocol (fake-printer = Bambu, fake-moonraker,
                fake-octoprint, fake-prusalink, fake-sdcp)
plans/          living plan documents
```
