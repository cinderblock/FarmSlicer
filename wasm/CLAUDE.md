# wasm: the browser engine

`build.sh [st|mt|all]` needs the toolchain from `toolchain/bootstrap.sh` +
`build-deps.sh all` / `all-mt`. It applies `patches/orca-wasm.patch` to the
OrcaSlicer tree and undoes it when it ends (also when it fails). The native
build can't configure a patched tree ("cannot create imported target
noise::noise"): don't run both at once, or use `ORCA_SRC_DIR=<copy>`. A killed
run (`kill -9`) leaves the tree patched. Output:
`web/public/wasm/{st,mt}/farmslicer-engine*.{mjs,wasm,data}` + `manifest.json`.

From the repo root,
`node wasm/test/smoke.mjs --variant st --config <merged.json>` slices a cube
(`--plate`: three parts from two models; `--package`: a `.gcode.3mf` too;
`--live`: the live view's frames; CI runs the first two with `--live`, and
`--plates`). `test/resolve-profile.mjs` produces such a config from the
profiles dir without a server (one filament; a multi-filament config comes from
`POST /api/jobs` with `source=browser`, its `config_json`).

- An empty config fails libslic3r's validation ("Relative extruder addressing
  requires ... G92 E0").
- The `mt` variant needs cross-origin isolation (COOP/COEP; the server and
  `vite dev` both send them) and a secure context.
- `mt` slices in an arena of `engine_threads()` (at most 16). Without it
  libslic3r waits at its first parallel step for as many threads as the
  computer has, so it hung at "Slicing" for good on anything with more than 16.
  `smoke.mjs --variant mt --threads 2` is that case on any computer.
- Bumping the OrcaSlicer submodule: check that the patch still applies with
  `git -C extern/OrcaSlicer apply --check wasm/patches/orca-wasm.patch`.
- `fs_version` reports what an engine supports, and the worker refuses what an
  older engine would ignore. Engines built before `fs_set_options` existed
  slice without a package (the worker skips the options), and their jobs can't
  be sent until re-sliced.
- The pipeline itself is `cxx/slice_core`: read `cxx/CLAUDE.md` before changing
  it.
