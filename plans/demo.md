# Public demo at demo.farmslicer.com

`plans/demo.md`

## Goal

A FarmSlicer anyone can try from farmslicer.com's "Try the demo" button,
without installing anything or owning a printer. Asked by the maintainer on
2026-10-26, with the project site; on 2026-12-31 what it should show:

- a (fake) print running, that you can open, follow, pause and stop;
- recent jobs and prints to look at;
- models that are already sliced, in several versions, to compare;
- all of it interactive.

## Decisions already made (don't re-ask)

- 2026-10-26, the maintainer: **open (no sign-in), in the browser, simulated
  printers.**

## Design (recommended 2026-12-31; waiting for the maintainer's yes)

**The real web app, built with a demo backend that runs in the visitor's own
browser, on static hosting.** No server, nothing shared between visitors, no
uploads, nothing to abuse or reset. The alternatives are at the end.

1. **`web/demo/`**: a second Vite mode (`vite build --mode demo` →
   `dist/demo`). `main.tsx` starts the demo backend before the app when the
   mode is `demo`; the normal build has none of it.
2. **The backend is Mock Service Worker** (`msw`, MIT). It answers `fetch`,
   `<img>` and worker requests, `EventSource` (`sse()`) and `WebSocket`
   (`ws`), so no page of the app has to know. Its worker takes the place of
   `public/sw.js` (one worker per scope), so the demo has no push
   notifications.
3. **Recorded data, not hand-written data**: `web/demo/record.mjs`, built on
   `tests/lib.mjs`, starts the published image with its own empty volume,
   makes the farm (printers, people, a project, jobs, prints with outcomes),
   really slices the models, and saves the API's answers and the G-code. A
   change to the API means running it again, not editing JSON. Dates are
   saved as offsets, so "2 hours ago" stays true.
4. **State on top**: a small store in IndexedDB holds what the visitor
   changes (queue, sent prints, outcomes, printer settings), over the
   recording. A "Reset" puts it back.
5. **The fake printers are clocks**: a print's layer, percentage,
   temperatures and place in the file are worked out from when it started,
   any pauses, and the G-code's own layer times. So a reload, a second tab
   or a stopped worker can't lose it. One long print is always partway;
   when it ends it starts again. What a visitor sends runs fast (about a
   minute), so they reach "How did it come out?".
   - One is a Klipper printer: those report the byte they are at, so the
     layer view follows the nozzle to the move. The others: a Bambu Lab with
     an AMS (trays, mapping), one idle, and one offline.
6. **Models**: 3DBenchy (CC0 since February 2025), and parts of our own made
   with `web/src/model/primitives.ts`. Nothing else without a licence that
   allows it.
7. **Versions to compare**: each model as 0.20 mm Standard, 0.20 mm Strength
   and 0.12 mm Fine. The first two overlay well (same layers); a different
   layer height reads better side by side (`slice-history-and-diff.md`).
8. **A strip across the top**: "Demo: simulated printers. Everything stays
   in this browser." with Reset, and Run your own.
9. **Whatever isn't covered says so**: an unknown `/api/*` request gets a
   501 and a console error, never the app's `index.html`. Pages the demo
   leaves out (accounts, roles, integrations) are out of its menu: the
   demo's person doesn't have those permissions.

### Slicing in the demo

The browser engine already slices without the server, but three steps around
it are the server's: merging the profiles (`src/profiles.rs`), reading the
sliced package (`src/package/`), and the G-code check (`src/gcode/`). A job
without them can't be sent to a printer.

Don't write them again in JavaScript, and don't fake the check's verdict.
They are nearly free of the server already (they open files by path, and
`gcode::site_limits` reads the database), so move them to a crate of their
own that the server uses and that also compiles to WebAssembly for the demo.

### Hosting

- A Worker of its own with only static assets (`farmslicer-demo`), at
  demo.farmslicer.com, like the project site (a separate repo,
  `farmslicer.com`). Its own hostname because the app owns its paths
  (`/api`, `/wasm`, `/jobs`), and the service worker its scope.
- `_headers` sends COOP `same-origin` and COEP `require-corp`, as the server
  does: the multithreaded engine needs them.
- Deployed by this repo's CI, from the `wasm-engine` artifact it already
  builds. Workers Builds would have to build the engine from scratch.
- Needs, each with the maintainer's OK: the Worker and the hostname in the
  ops repo, and one scoped deploy token as a secret of this repo.

## Steps

1. [ ] The maintainer's yes to the design, and the questions below
2. [ ] `record.mjs`, and a recording
3. [ ] Demo mode: the backend, the clock printers, the strip, Reset
4. [ ] The Slice page opens on a sliced model with its versions in the
   history
5. [ ] Playwright, against the built demo: each page opens with no 501 and
   no console error; follow, pause and stop the print; send a plate; compare
6. [ ] Hosting (staged for approval), then the first deploy. Not linked yet
7. [ ] The shared crate, and slicing in the demo
8. [ ] Review of the texts, then `SITE.demoLive` on farmslicer.com
   (`app/site.ts`)

Done before: "Source code" is linked on every page (AGPL section 13).

## Open questions for the maintainer

1. **Go with this design?** Recommended: yes.
2. **"Compare with..." on a job's page?** Today slices can only be compared
   on the Slice page, among those this browser remembers; `/jobs` can't.
   Visitors will look in Jobs first. It would be a feature of the real app
   too (`SliceCompare` only needs two job ids). Recommended: yes, before
   step 4.
3. **Link it from the site before slicing works (after step 6), or after
   (step 8)?** Recommended: after. Slicing in the browser is the first thing
   the site promises.

## Findings

Checked 2026-12-31 on 23a211c, by reading; nothing has been built or tried:

- The server has 191 routes. The pages the demo needs (printers, jobs,
  prints, queue, projects, slice) use a fraction of them.
- There's no API client to swap: pages call `fetch` directly, G-code is read
  in a worker, thumbnails are `<img>`, status is an `EventSource` and cameras
  a `WebSocket`. Hence a service worker, not a fake client.
- The engine fits static hosting: 10.0 MB (`st`) and 10.7 MB (`mt`), and
  Workers takes files up to 25 MiB. The G-code has to stay under that too:
  store it gzipped.
- msw 3.0.13's service worker passes a web worker's request to a page only
  while one is visible (`resolveMainClient`), else to the network. So keep
  recorded G-code as real files that also answer there.
- msw has to be in the third-party notices, or the build fails
  (`vite.config.ts`, `third-party-notices`).
- `tests/fake-*` need the real server: good for `record.mjs`, no use in the
  browser.

## The alternatives

- **The real server in a container**, visitors as guests, `tests/fake-*`
  beside it: the least new code, and every feature works. But a public,
  anonymous service to run, one slice at a time for everyone, strangers'
  uploads to hold and wipe, visitors stopping each other's prints, and not
  "in the browser".
- **The real server on Workers** (D1, Durable Objects): most of `src/` would
  need porting, and server slicing can't fit the limits.

## Things not to do

- Don't connect the demo to a real printer, or run any of it on a network
  that has one.
- Don't record from a real farm: names, addresses and models would go public.
- Don't let the demo's code into the normal build.
