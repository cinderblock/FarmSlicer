# Slice → print flow: target first, re-target fast

## Goal

Revisit how someone goes from a model to a print. Reported problems:

1. It's too easy to start slicing and slice with settings that don't match
   the printer it ends up on (model, nozzle, plate, or a filament that isn't
   loaded).
2. A user expected to choose the filament when choosing the printer (from
   what that printer has loaded).
3. With two printer types it's workable to slice for both and pick later;
   that doesn't scale.
4. After slicing, choosing a printer of another type (or another material)
   should make re-slicing for it quick and easy.

## What exists today (from the code, 2026-12-13)

- **Slice page** (`web/src/pages/Slice.tsx`, settings panel ~l.1410): native
  selects in this order: Printer (default **"Any available"**), Model,
  Nozzle, Build plate, Print Quality, Material (type), Variant, Filament
  (every profile for the machine), filament slots + colours, Supports,
  Quick Settings, **Routing** ("Auto-assign" / "Lock to selected printer"),
  Group, Project.
  - "Any available" slices for `modelChoice || offeredModels[0]`: the first
    model in the list when nobody chose one. Nothing says that's a guess.
  - Picking a printer locks model/nozzle/plate to it, but the filament list
    is still every profile: loaded trays only feed the *support* material
    defaults (`loadedMaterials` → `defaultSupportMaterials`).
- **Send** (`components/SendDialog.tsx`, from `SliceResult`'s "Send to
  printer…"): lists every printer; ones that don't fit are disabled with
  `printing::incompatibility`'s reason ("sliced for a 0.4 mm nozzle; X has
  0.6 mm", "sliced for a Bambu Lab X1 Carbon; …"). Dead end: no way forward
  from a disabled printer except going back and re-slicing by hand.
  Filament mismatch shows only in the tray mapping.
- **Re-slice** exists: `/slice?from=<job>` loads models, plates, profiles,
  overrides into the Slice page; the user then changes the printer and
  slices again. Profiles are by name, so a different machine means the
  process/filament reload picks new defaults (overrides survive).
- **Queue / dispatch** (`src/queue.rs` `fit`, `src/dispatch.rs`): queued
  plates go to printers that fit the *already sliced* plate. **Autoplate**
  (`src/autoplate.rs`) already slices on the server on demand from a
  project item's recipe.
- `Tray` (`web/src/printers.ts`) carries material, colour, name, remain, temps
  and nozzle, **not** Bambu's filament id (`tray_info_idx`, e.g. `GFA00`),
  so matching a tray to a profile today is by material + name.

## How established tools do it

- **Bambu Studio / OrcaSlicer**: printer preset first; "Sync AMS filaments"
  fills the filament list from the connected printer's trays (by
  `tray_info_idx`), colours included. Mismatch at send time is a warning.
- **Farm services (SimplyPrint, 3DPrinterOS, AutoFarm3D)**: the user submits
  *intent* (model + material + quality); the system slices for the printer
  that takes the job, at assignment time, per printer type. G-code is an
  output per target, not the thing the user picks.

## Proposal (after Neon's review)

Two layers. **A** ships alone and fixes 1, 2 and 4; **B** is the scalable
answer to 3 and builds on A's plumbing (tray → profile matching,
machine → machine mapping). Leading with B is wrong for this farm: bed
size, time, cost, supports and approvals depend on the machine, so people
need an honest preview before they commit; a handful of mixed printers is
picked by machine and spool; and B can't slice browser-kept models
(`keepLocal`) at dispatch.

### A. Target first, filament from the target, one-click re-target

**A1. "Print on" leads the settings panel.**
- One compact card for the chosen target, with a **Change** button that
  opens a React Aria popover (a sheet below 800 px); a chip rail instead
  when there are ≤ 3 targets. Never a full card per printer inline (it
  buries Slice at 360 px).
- Targets: each printer, plus **"Any <model> · <nozzle>"** only for groups
  of 2 or more (machine profile + nozzle). Printer subline: model · nozzle
  · plate, and a pill: Idle / Printing (18 min left) / Offline / Needs
  approval. Type subline: "2 of 3 free · Textured PEI" ("on 2 of 3" when
  plates differ). Idle first; busy and offline stay selectable; printers
  `access` denies are left out, approval ones badged (the same rules
  SendDialog applies, checked before slicing).
- The equipment line ("0.4 mm nozzle · Textured PEI", **Change** where
  `can_set_equipment`) replaces the Model/Nozzle/Build plate selects and
  the hint paragraph. Routing goes away: a printer = locked, a type = any
  of that type.
- **Gate slicing, not viewing.** Models can be dropped and inspected before
  a target is chosen (bed = the farm's most common type, with "Showing the
  X1 Carbon bed — choose a printer to slice"). Preselected when the farm
  has one type, on `/slice?printer=`, or from the last choice. No printers
  configured: "No printers added yet — choose a printer model to slice"
  (today's model list).

**A2. One filament list, loaded spools first.**
- Fold today's three filament UIs (Material/Variant/Filament selects, the
  `.filament-slots` list with colour inputs, the free-text Color field)
  into one slot list. Filament 1 is a slot like the others; support-only
  filaments the Supports panel adds show there too (so Send asking for a
  second tray isn't a surprise). **+ Add filament**.
- A slot opens a picker: **"Loaded on X1C-2"** (dual-nozzle printers:
  **Left nozzle** / **Right nozzle** groups, as `TrayPicker.tsx` does, and
  the chosen tray's side feeds the nozzle plan) or **"Loaded on X1 Carbon
  printers"** with "3 printers" counts; then **"Other filaments (not
  loaded)"** by material/variant. A swatch sets profile *and* colour.
  1-column list / 2-column grid at 360 px, 44 px targets.
- Tray → profile: add `tray_info_idx` to `Tray` (Bambu reports it) →
  the vendor profile's `filament_id`; non-RFID / generic spools ("Generic
  PLA", material + colour only) map to the generic profile of that
  material, and the exact profile can still be changed without losing the
  tray link.
- Printers that don't report spools (Klipper, PrusaLink, OctoPrint): no
  "Loaded" section; "Pick the filament you'll load on Prusa-1".
- Warnings, inline:
  - loaded on another printer of the farm: "PETG isn't loaded on X1C-1.
    X1C-2 has black PETG — **Switch to X1C-2**";
  - loaded nowhere: "Not loaded on X1C-1 — someone will need to load it
    before printing.";
  - type target, several filaments: check the **intersection**: "No single
    X1 Carbon has all of these loaded together.";
  - more filaments than the target can feed (no AMS, too few trays).
- The chosen printer and trays travel to SendDialog (preselected; today it
  takes `usable[0]` and its own tray guess).

**A3. Slice button names the target.** "Slice for X1C-2" / "Slice for any
X1 Carbon"; with none chosen, "Choose a printer to slice" (opens the
picker); a cache hit: "Show slice for X1C-2" + "Already sliced at 2:14 PM
with these settings." + Slice again; while slicing, "Slicing for
X1C-2…". Sticky at the bottom below 800 px. Changing the target while the
Preview is showing never starts a slice by itself: the button becomes
"Re-slice for A1-1" and the Preview gets a one-line banner.

**A4. Re-target in one click.**
- Where: SendDialog rows that don't fit ("Slice for A1-1" on the row);
  compatible printers whose loaded material differs ("Re-slice for loaded
  filament…"); the Job page; the Slice page's target picker while a slice
  is shown (A3).
- Confirmation **inline** in the dialog (`← Back`, never a second modal):
  "Slice for A1-1?" / "Your model, plate layout, and custom settings stay
  the same. What changes:" then one line per change — Printer, Quality,
  each Filament (with the tray it matched, or "isn't loaded on A1-1 —
  you'll need to load it before printing"). Parts that don't fit the new
  bed (size, exclusion zones, the dual-nozzle reach area) block it:
  "Parts don't fit on A1-1's 180 × 180 mm plate." → **Open on Slice page
  to adjust**. Actions: **Slice for A1-1**, **Edit settings first**
  (`/slice?from=<job>&printer=<id>`), Cancel.
- Mechanics: `POST /api/jobs/{id}/retarget?dry_run=1 {printer_id |
  machine, nozzle}` returns the mapped inputs and the change list (pure
  mapping in Rust, unit-tested: process by `layer_height` + name stem,
  filament by `filament_id` / tray / material, bed fit from the plate
  layout). Then the **Slice page** does the slice
  (`/slice?from=<job>&printer=<id>&go=1`), so both engines and
  browser-kept models work unchanged; it opens the preview with Send
  preselected on that printer. The new job records `retargeted_from`
  (one nullable column); the Job page lists siblings ("Also sliced for:
  A1-1, H2D-1").
- Slice history (`sliceCache`) already makes going back free.

**A5. Pulled in from B (cheap).**
- **Add to queue** in SliceResult and on busy rows in SendDialog (today
  only the Job page has `QueueButton`): makes "Any X1 Carbon" pay off now.
- Quality shown as clean labels ("0.20 mm Standard", "0.16 mm Fine") from
  the same layer-height + stem the mapping uses: B's quality class later.

**A6. The rest of the panel.** Order: Print on → Filament → Quality
(chips when ≤ 4, else a React Aria listbox) → Supports → **More
settings** (Quick settings, Changes by height, Project, Compute; Group
outside only with 2+ chargeable groups) → Slice. No native selects and no
`title=` in the rebuilt pieces (today: Preview tab, colour inputs,
+ Filament, Remove, + Change by height, Plate tabs).

### B. Print intent: slice per printer type at dispatch (later)

- "Print on: any printer that can do black PLA" (intent: material,
  colour, quality class, nozzle, maybe plate). A queue entry holds the
  intent and the job's models; `queue::fit` matches printers by intent;
  when a type without a slice is picked, the server slices for it
  (autoplate's path, A4's mapping), caches per machine profile, checks the
  G-code, and sends. Users preview one representative slice.
- Needs: an intent model, `queue::fit` on intent, several slices per job
  (`slices` per machine profile), server-kept models. Plan separately once
  A has been used; colour as a hard queue filter stays out until then.

## Decisions already made (don't re-ask)

- Scope: A now; B planned after A has been in use for a few weeks
  (owner, 2026-12-14).
- A target is **encouraged, not required**: slicing works without one
  (the card asks "Choose a printer" and the Slice button names the model
  it slices for). This replaces A1's "gate slicing" and A3's "Choose a
  printer to slice" button (owner, 2026-12-14).
- Ship in steps: A1+A3 → A2 → A4 → A5/A6 (owner, 2026-12-14).

## Open questions

(none)

## Findings

- Headless checks that slice need a secure context: over
  `http://10.255.x.x` `crypto.subtle` is missing ("Cannot read properties
  of undefined (reading 'digest')" in `fileDigest`). The scripts reach Vite
  through a localhost TCP proxy (`net.createServer` piping to the LAN
  address), which is secure.
- Before step 3, changing machine on the Slice page reset the quality to
  0.20mm Standard and the filament to basic PLA whenever the names were
  per machine ("@BBL X1C" vs "@BBL A1"): the material was lost.
- The go auto-slice is an effect that calls `handleSlice` (state set in an
  effect): suppressed with a reason; the URL asks for it once loaded.
- The Slice page doesn't load over plain http on a LAN address
  (`vite --host 10.255.x.x`): `crypto.randomUUID is not a function` in
  `sliceDraft.ts` `tabDraftId` (not a secure context). Headless checks
  polyfill it with an init script; localhost or https are fine.
- The repo has no Prettier config and isn't Prettier-formatted: running
  `prettier --write` on `Slice.tsx` reflowed ~1000 lines. Format only new
  files, at 120 columns.
- `react-aria-components` (1.23) is the first React Aria piece in the app
  (`components/TargetPicker.tsx`): `DialogTrigger` + `Popover` + `ListBox`
  with sections; style through `data-hovered` / `data-focused` /
  `data-selected` / `data-focus-visible`.
- `Slice.tsx` lint has two older `set-state-in-effect` errors and one
  `exhaustive-deps` warning (lines near the profile reload and the
  resolved config); the step-1 preselect avoids adding a third by setting
  state while rendering, guarded by `autoPicked`.

- React Aria's NumberField rounds to `step` on commit, and even rounds the
  value it's given ("snap"): profiles' 0.15 would show as 0.16.
  `commitBehavior="validate"` keeps it; a step the value isn't on then
  counts as invalid, so `stepFor` picks a finer one.
- React Aria's hidden inputs carry `title=""` (it hides the browser's own
  validation tip): a check for leftover `title=` must skip empty ones.
- `.setting-row` was defined twice (Quick Settings' rows and the Settings
  page's cards), so Quick Settings had card padding: now `.override-row`.

## Step 3 design change (2026-12-14)

The mapping lives in the web app only (`retarget.ts`), not in a Rust
`retarget?dry_run` endpoint: the Slice page already holds the target's
profile lists and loaded spools, and the bed-fit check needs the models'
geometry, which only the Slice page has loaded. So SendDialog's confirm
says what will happen (that printer, its loaded spools, same parts and
settings) and the per-setting change list shows on the Slice page while
it slices; slice history makes going back free.

## Neon review (2026-12-13)

Gemini 4 Neon agreed with A-then-B. Taken: don't block viewing behind the
picker; dual-nozzle Left/Right groups; bed-fit check and browser-kept
models in re-target; material-only re-target; one filament list instead
of three; type targets check the intersection of loaded spools; carry
printer and trays into SendDialog; compact card + popover for mobile;
busy/offline/access/non-reporting cases; "Switch to X1C-2" pivot; "Any
<model>" only for 2+; More settings disclosure; Add to queue;
`retargeted_from`; clean quality labels; most microcopy. Changed: re-target
slices through the Slice page (`?from=&printer=&go=1`) instead of a
server-only slice, so browser-kept models need no special case.

## Progress

- [x] Survey current flow
- [x] Neon design review
- [x] User picks scope
- [x] **Step 1: A1 + A3** — "Print on" card + popover
  (`web/src/printTargets.ts`, unit-tested; `components/TargetPicker.tsx`):
  printers (free first, state pill, time left), "Any <model> · <nozzle>"
  for groups of 2+ ("2 of 3 free · plate"), "No particular printer" (the
  Model/Nozzle selects). Model select only without a target; nozzle not
  for a type. Routing select gone (a printer = `lock`, else `auto`).
  Preselected: the farm's only kind of printer, else the last choice in
  this browser (`farmslicer.slice.target`). Unset: the farm's most common
  model. Slice button: "Slice for X1C-2" / "for any …" / "for <model>".
  Checked headless (Playwright) at 1400 and 360 px against a stub server.
- [x] **Step 2: A2** — server: `Tray.filament_id` (Bambu `tray_info_idx`),
  `/api/filaments` carries each profile's `filament_id` (d2f3f10). Web:
  `web/src/filaments.ts` (unit-tested: spool → profile by filament id,
  then name, then generic; loaded spools of a target merged; notes:
  elsewhere / nowhere / support / split / too-many) and
  `components/FilamentPicker.tsx` (button + popover: search, loaded
  sections per nozzle, other profiles by material, maker's own first).
  Material/Variant/Filament selects and the free-text colour are gone.
  A pick records its spool; the Send dialog starts on the job's printer
  (`printer_id`, also from Job and Jobs pages) with those trays when
  they're still loaded. Checked headless against a stub server with
  mocked statuses.
- [x] **Step 3: A4 (re-target)** (cdafdc0)
  - [x] `web/src/retarget.ts` (pure, unit-tested): process by name stem,
    then layer height (Standard first); filament: a spool loaded on the
    target of the same material, else the same profile name for the new
    machine, else that material's generic, else the maker's default of it.
  - [x] Slice page: every machine change remaps process and filaments with
    it (today it falls back to 0.20mm Standard and basic PLA, losing the
    material); the reslice note lists what changed.
  - [x] `/slice?from=<job>&printer=<id>[&go=1]`: load the job for that
    printer; `go` slices once everything is loaded and the parts fit,
    else says why and waits.
  - [x] SendDialog: "Slice for A1-1" on rows that don't fit (inline
    confirm: Slice for X / Edit first / Back); "Use its spools" where the
    printer has none of a filament's material opens the Slice page for it
    without slicing (the mapping never switches material by itself, so
    re-slicing alone would change nothing: Neon caught it). Copy reviewed
    by Neon (2026-12-14).
  - [x] Server: `jobs.retargeted_from`, sent by the Slice page when the
    printer or machine differs from the source job; Job page "Also sliced
    for: A1-1, H2D-1". e2e test.
- [x] **Step 4: A5 + A6**
  - [x] `components/Choice.tsx`: React Aria `Chips` (RadioGroup, up to 4
    short options), `SelectField` (Select + ListBox, sections), `Choice`
    (picks one), `ColorButton` (ColorPicker in a popover). Replaces every
    native select, the colour inputs, the height number input, the new
    project's name and the keep-local checkbox on the Slice page.
  - [x] Quality: clean labels from the profile stem ("0.20 mm Standard"),
    sorted by layer height; full names only where two would read the same.
  - [x] Panel order: Print on → equipment → Filament → Quality → Supports
    → Group (only with 2+ chargeable groups) → **More settings** (React
    Aria Disclosure: Quick settings, Changes by height, Project, Group with
    fewer than 2, "Slice on" only when this browser can slice); closed
    until opened, its line says what's set inside (Neon: opening by
    itself pushed Slice off a phone's screen).
  - [x] Add to queue: SliceResult (pinned to the printer it was sliced
    for, else any that fits); SendDialog busy rows "Queue for X1C-2"
    (that plate, pinned). `QueueButton` takes a printer.
  - [x] No `title=` in the pieces rebuilt: the texts move inline (hints)
    or to `aria-label`; SliceResult's plate tabs put the plate's time and
    weight in the stats line.
  - [x] Checks (tsc, 170 unit tests, lint: only the 2 older errors);
    headless at 1400 and 360 px against the stub (shots/shoot5.mjs):
    qualities, colour picker, More settings summary, Group outside with
    2 groups, queue from the result (pinned) and from Send's busy row.
  - [x] Neon copy/UX review (2026-12-14): taken: More settings stays
    closed, summary only while closed, "Slice on" hidden without a browser
    engine, "View queue" links, the queue form on its own line, Send rows
    wrap below 480 px, nozzle chips on one row, non-breaking "0.4 mm",
    height changes as cards with the hint first, shorter copy, changelog
    rewrite. Not taken: Quick Settings' own chevron (OverridesPanel isn't
    in this step); "10m" vs "10 min" (two older formatters).
  - Not in step 4: `title=` in the 3D view's toolbars and tools
    (ModelViewer, ObjectPanel, PaintTool, CutTool, MeasureTool), native
    inputs inside OverridesPanel/SupportsPanel and SendDialog's radios,
    checkboxes and plate select.
- [x] Pushed as 862f1a3.
- [x] **Step 5: what steps 1–4 left** (owner, 2026-12-18: "do it", "should
  never had been created in the first place. fix it")
  - [x] Access before slicing: the Slice page joins
    `/api/printer-access/mine` to the printers (`printTargets.ts`
    `withAccess`, `isOpen`, `accessText`). Closed printers are listed last,
    can't be chosen, and don't count for "any <model>", the automatic
    choice, loaded spools, or the default plate; ones that need approval say
    so in the list and on the card. `access::standing` (an approval you
    could give yourself = allowed) now answers for both that endpoint and
    the Print dialog; e2e checks in `printer-access-e2e.mjs`.
  - [x] No `title=` in the 3D view, the G-code preview, or the comparison:
    `components/Tip.tsx`; texts that only repeated a label are gone,
    long values in the comparison open in place.
  - [x] Quick Settings (and the profile editor, same `SettingInput`),
    Supports, and the Print dialog on React Aria controls.
  - [x] Checks: tsc, unit tests, lint, every e2e (`printers-e2e` stops on
    buildhost on master too: ISSUES.md; it passes in CI);
    headless at 1400 and 360 px (shots/shoot6.mjs, mocked access).
  - [x] Neon copy/UX review, 2026-12-21. Taken: shorter access texts (the
    rule's `note` is its own field now), "1 of 2 needs approval", clearer
    tips and What's new, outlined row buttons in Print, Save as Profile
    opens clear of the Slice button, and the phone toolbars (they grew to
    1014 px, so focusing a button scrolled the whole 3D view sideways).
    Not taken: a pinned footer in the Print dialog (its actions are at the
    end of a page that scrolls; the screenshot had cut it off).
  - The pages outside the Slice and Print flow lost their `title=` in
    `plans/title-tooltips.md`. The 3D view's and the preview's controls:
    `plans/viewer-controls.md`.
  - [x] Pushed as 66ce940; CI passed.
  - [x] A second Neon review (its quota had run out) came in 2026-12-24. Taken: no live state on closed printers in Print, "Separate material" for supports, a tip per paint tool, "Saved". Its clipped scale boxes were already fixed (4a6202f). Not taken: "centre" on the buttons, the dot where printer lines wrap.
- [ ] 2027-01-04: a scheduled thread looks at how A was used and recommends
  whether to plan B.
