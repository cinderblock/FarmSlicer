# CLAUDE.md

FarmSlicer — web-first headless slicing service for small 3D print farms.
Rust backend (axum + tokio), libslic3r (via the OrcaSlicer submodule) for slicing
both natively and compiled to WebAssembly for in-browser slicing, React +
TypeScript frontend. AGPL-3.0 (inherited from libslic3r).

`README.md` is the user-facing overview (running, building, API, layout). This
file holds the facts an agent needs that the README doesn't.

## Where things are written down

- **Before working in a folder, read its `CLAUDE.md`**: `src/`, `web/`, `cxx/`,
  `wasm/`, `tests/`. They hold that folder's rules and traps. Claude Code loads
  one only when it opens a file there, not when a shell command does.
- `docs/architecture.md` is the code map: what each file is and how the parts
  fit together. Search it before searching the code.
- `plans/` has living plans, `issues/` and `ISSUES.md` the known problems.

**Keep this file small.** It loads into every session. No file maps here: a new
or moved module goes in `docs/architecture.md`. A trap or rule about one folder
goes in that folder's `CLAUDE.md`, beside its code. Only what every session
needs belongs here.

## Build & Run

**The Dockerfile is the reference build.** Its stages: `orca-deps` (OrcaSlicer's
C++ deps, slow, cached) → `libslic3r` → `web-deps` → `notices`
(`THIRD-PARTY-NOTICES.txt`) → `web` (Bun + Vite) → `server` (cargo,
links libslic3r through the cxx bridge) → `runtime` (ubuntu + binary +
`dist/web` + `resources/{profiles,info,flush}`). `docker build -t farmslicer .`
is the whole thing; `--build-arg JOBS=N` caps parallelism on a shared box.

Native builds mirror the Dockerfile's steps:

1. `git submodule update --init` (OrcaSlicer, pinned to tag **v2.4.2**).
2. Build the deps superbuild in `extern/OrcaSlicer/deps/build` with all `dep_*`
   targets except `dep_wxWidgets dep_GLEW dep_GLFW dep_OpenCSG dep_WebView2
   dep_OpenSSL dep_CURL`, then libslic3r in `extern/OrcaSlicer/build` with
   `-DSLIC3R_GUI=OFF` (targets `libslic3r libslic3r_cgal libnest2d`).
   OrcaSlicer's top-level CMake still demands DBus, glfw3, curl and OpenSSL on
   Linux with the GUI off: `libdbus-1-dev`, `-Dglfw3_DIR=docker/cmake-stubs`
   and `-DCMAKE_MODULE_PATH=docker/cmake-stubs` (stub glfw3 package, stub
   curl and OpenSSL find-modules) satisfy it. libslic3r uses no curl and
   only MD5 from OpenSSL, which `cxx/shims/openssl/md5.h` (standalone, shared
   with the wasm engine) provides; the stub's `OpenSSL::Crypto` carries that
   include directory (`FARMSLICER_SHIMS_DIR`). So the C++ side has no
   OpenSSL, and the Rust side's vendored one is the binary's only OpenSSL
   (`plans/openssl-in-deps.md`). A deps build from before that still holds
   OrcaSlicer's OpenSSL 1.1.1 (and libslic3r built against its headers):
   rebuild both.
3. `cd web && bun install`, `node scripts/third-party-notices.mjs` in the root
   (writes the gitignored `THIRD-PARTY-NOTICES.txt` the web build ships), then
   `cd web && bun run build` → `dist/web`. (`bun run dev`
   proxies `/api` to :9337, or to `FARMSLICER_DEV_API`.)
4. `cargo build --release` → `target/release/farmslicer`; run from the repo root
   (it reads `extern/OrcaSlicer/resources` and serves `dist/web`). Port 9337.

- Linux needs GNU ld (`.cargo/config.toml` sets `-fuse-ld=bfd`): the static
  C++ archives have circular deps that need `--start-group`.
- `FARMSLICER_SKIP_CXX=1` skips the C++ bridge (build.rs returns early and
  sets cfg `farmslicer_no_cxx`): `src/slicer.rs` compiles a stub slicer that
  fails every server slice, so the binary links and runs without libslic3r.
  `cargo check`/`cargo test` with it work anywhere OpenSSL can build (not on
  this Windows box without Strawberry Perl; not in WSL without make).
- **Tests**: `cargo test` (the server and `crates/`); `tests/run-e2e.sh` for the API (Linux only; from
  Windows, on buildhost: `tests/CLAUDE.md`); `cd web && bun test` and
  `bun run lint` for the web app. CI runs them all.
- Windows: Visual Studio Build Tools, Strawberry Perl (MSYS perl can't build
  OpenSSL), CMake before Strawberry's `c/bin` in PATH. `build.rs` expects the
  MSVC layout (`Release/` subdirs, `.lib`), and OCCT/GMP/MPFR DLLs must be
  copied next to the binary. The server builds OpenSSL from source (the
  `openssl` crate's `vendored` feature, for Web Push), which needs Strawberry
  Perl: typecheck on Linux if that bites. Nobody has built on Windows since the
  v2.4.2 bump.
- **Prebuilt deps are not portable across compiler major versions**: GCC links
  them with LTO bytecode (`lto1: fatal error: bytecode stream ... generated with
  LTO version 13.1 instead of the expected 15.1`). Rebuild deps with the
  compiler you link with — the reason the build lives in Docker.

### Browser engine

`wasm/build.sh [st|mt|all]`, tested with `wasm/test/smoke.mjs`. Toolchain,
options and traps: `wasm/CLAUDE.md`.

### Dev on buildhost

The LAN build box, buildhost (24 cores, Docker), is where native builds happen; no sudo/apt there
without the maintainer's per-change OK. Working dirs this project has used:
`~/farmslicer-docker` (Docker build context), `~/farmslicer-wasm` (engine
build with its own OrcaSlicer copy), `~/wasm-ref/wasm-deps` (Emscripten
toolchain + deps). Dev containers run on **port 9338**; 9337 is production.

## Deploying

Never from this repo. CI pushes `ghcr.io/cinderblock/farmslicer:<sha>`; the
ops repo (`OWNER/ops`, `servers/buildhost/stacks/farmslicer/`) pins the
digest and deploys. **A push to master ships by itself**: CI's image becomes
`:latest`, and Renovate in the ops repo moves the pin to it on its next run
(three a day, often hours late; 7 AM to 10 PM Pacific) once the image boots
there, which deploys it. Rollback: revert the pin commit. The old SSH
`deploy.sh` skill is gone on purpose. A push that changes only Markdown,
`plans/` or `issues/` doesn't start CI.

**Releases** are apart from that: a `v<version>` tag gives an image CI already
built a version number (README, "Releasing"; `plans/first-release.md`). Pushing a
tag and publishing the draft each need the maintainer's yes. `:stable` is the
newest release; `:latest` follows master, and production follows `:latest`.

## Architecture

- Rust handles HTTP, job queue, database, profile resolution; libslic3r does
  the slicing. `SlicerHandle(slicer::SlicerBox)` with `unsafe impl Send + Sync`,
  behind a `Mutex` → one slice at a time; queued jobs wait on the mutex.
- Profile system merges machine + process + the job's filaments (child keys
  win; several filaments as OrcaSlicer combines them) into one config
  object; per-job overrides are merged on top; stored on the job as
  `config_json`. Both engines consume exactly that JSON.
- Every job keeps its source models (uploaded with the job, browser slices
  too, unless kept on the device), its inputs and its plate, so it can be
  sliced again (`/slice?from=<job>`) or deleted with its files.
- Supports: the Slice page sends `enable_support` (on by default),
  `support_filament` / `support_interface_filament` and the filaments they
  point at (1 = the part's, 2 = the interface's, 3 = a separate base).
  On dual-nozzle printers libslic3r picks each filament's nozzle; the
  package records it and the AMS mapping keeps each filament on an AMS that
  feeds its nozzle (`AmsUnit.nozzle` from the unit's `info` flags).
- Browser slicing: `POST /api/jobs` with `source=browser` creates the job and
  returns `config_json`; the worker slices; progress ticks go to
  `/api/jobs/{id}/progress` (409 = cancelled, stop); the G-code and stats go to
  `/api/jobs/{id}/result`, which files them like a server slice.
- SPA fallback serves `dist/web/index.html`; every response carries
  `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`; pages (`text/html`) also
  `Cache-Control: no-cache, no-transform`, which keeps a proxy from
  injecting scripts (Cloudflare's Web Analytics beacon, which COEP blocks).
- Accounts are passkeys only, no passwords and no configured secrets
  (`plans/auth.md`). `FARMSLICER_NO_AUTH=1` short-circuits auth for local dev.
- Permissions are capabilities, never an `admin` check
  (`src/permissions.rs`, `plans/organization-and-access.md`). Groups are a tree
  whose settings inherit downwards; they charge and share jobs, and carry quotas.
- Requests without the reverse proxy's LAN header are "remote" and fail closed
  (`plans/remote-access.md`).
- Printers are vendor-neutral behind `src/printer/`: each protocol (Bambu,
  Klipper, OctoPrint, PrusaLink, SDCP) is a driver, and the web UI renders its
  capabilities. Adding one: `src/CLAUDE.md`.
- `cxx/slice_core` is the one slicing pipeline, shared by the server and the
  browser engine.
- The G-code check (`crates/core/src/gcode/`, `src/safety.rs`) runs on every package before
  it can be sent.

## Known Issues

Each folder's `CLAUDE.md` has its own: untested printers and the G-code check's
limits in `src/`, the libslic3r workarounds in `cxx/`, and the `mt` engine, which
works in browsers but not in Node (so CI smoke-tests `st` only), in `wasm/`.

## Key Conventions

- Commit messages tell the story in `git log`: a short subject line, then
  body sections **Plan Context** (the plan, or its relevant section),
  **Progress** (where this lands along the plan: done, next) and
  **Instructions** (a cleaned-up version of the request that led to the
  commit). Concise, but complete enough to follow the trajectory.
- **This repo is public.** Private hosts and repos appear only as placeholders
  (`buildhost`, `OWNER/ops`), in files and in commit messages. Nothing
  deployment-specific (league or team names) belongs in the code.
- Rust 2024 edition. JS/TS uses **Bun** (`bun.lock`; no `package-lock.json`).
- A change people will notice gets a line in `web/src/changelog.ts` in the same
  commit (how to write it: `web/CLAUDE.md`).
- A Rust or npm dependency change needs nothing for the third-party notices
  (every build generates them), unless it brings a licence new to the repo:
  the generator fails, and once the licence is OK,
  `node scripts/third-party-notices.mjs --fetch-licenses` adds its text to
  commit. A C++ one (OrcaSlicer's deps, `wasm/toolchain`) needs `native.json`
  updated and `harvest-native.mjs` rerun.
- The submodule is pinned to an OrcaSlicer release tag. Bumping it means
  rebuilding the deps image layer and checking that the wasm patch still applies
  (`wasm/CLAUDE.md`).
