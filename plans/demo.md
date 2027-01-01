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
- 2026-12-31, the maintainer, on the design below: **"go for it. get it
  deployed and live"**. Each change to Cloudflare, the ops repo and the
  tokens still gets its own yes.
- 2026-12-31: **"Compare with..." on a job's page: yes**, in the real app too.
- 2026-12-31: **link it from the site after slicing works in it**, not before.
- 2027-01-01: **it stays in this repo**, not one of its own: it follows the
  server's answers and shares its code. Yes to the trial run, the ops push and
  the merge to `master`.
- 2027-01-01, on a prototype of the pencil cameras: **"yes, build it and push it
  live"**, and no "Camera view" button for a printer without a camera. That
  button is "Camera angle" since: "view" sounded like it opens the video.

## Design

**The real web app, built with a demo backend that runs in the visitor's own
browser, on static hosting.** No server, nothing shared between visitors, no
uploads, nothing to abuse or reset. The alternatives are at the end.

How it's put together, and how to build it: [web/demo/README.md](../web/demo/README.md).

1. **`web/demo/`**: a second Vite mode (`vite build --mode demo` →
   `dist/demo`). `main.tsx` starts the demo before the app when the mode is
   `demo`; the normal build has none of it, and fails if it does.
2. **The backend is a service worker of our own**, in place of
   `public/sw.js` (one worker per scope), so the demo has no push
   notifications. It answers `fetch`, `<img>`, worker requests and
   `EventSource`, so no page of the app has to know. It can't answer
   WebSockets: for the cameras, see 10. Not Mock Service Worker, as first
   planned: see Findings.
3. **Recorded data, not hand-written data**: `web/demo/record/`, built on
   `tests/lib.mjs`, starts the image with its own empty volume, makes the
   farm through the API (printers, people, a project, jobs, prints with
   outcomes), really slices the models, and saves the API's answers and the
   G-code.
   - **The recording isn't committed.** CI makes it from the image it has
     just built, so the demo can't drift from the server.
   - What's in the past is backdated in the server's own database between two
     runs, so its totals and estimates agree with the dates.
   - The browser moves every date by the time since the recording, so
     "2 hours ago" stays true.
   - The server runs with only the profiles the demo needs
     (`ORCA_RESOURCES_DIR`), and the browser gets the same ones.
4. **State on top**: IndexedDB holds what the visitor changes (queue, sent
   prints, outcomes, printer settings, their own slices), over the recording.
   "Start over" puts it back; so do a day's absence and a new recording.
5. **The fake printers are clocks**: a print's layer, percentage,
   temperatures and place in the file are worked out from when it started,
   any pauses, and the G-code's own layer times. So a reload, a second tab
   or a stopped worker can't lose it. Two prints are under way from the
   start, at a real printer's pace. What a visitor sends runs fast (a bit
   over a minute), so they reach "How did it come out?".
   - One is a Klipper printer: those report the byte they are at, so the
     layer view follows the nozzle to the move. Another is a Bambu Lab with
     an AMS (trays, mapping); one waits for its bed to be cleared, and one is
     offline.
6. **Models**: 3DBenchy (CC0 since April 2025), and parts of our own made
   with `web/src/model/primitives.ts`. Nothing else without a licence that
   allows it.
7. **Versions to compare**: each model as 0.20 mm Standard, 0.20 mm Strength
   and 0.12 mm Fine. The first two overlay well (same layers); a different
   layer height reads better side by side (`slice-history-and-diff.md`).
8. **A strip across the top** says what this is, with Start over and a link
   to the site.
9. **Whatever isn't covered says so**: an unknown `/api/*` read gets a 501
   and a console error, never the app's `index.html`; a change the demo can't
   make is refused in words. Pages the demo leaves out (accounts, roles,
   integrations) are out of its menu: the demo's person doesn't have those
   permissions.

10. **The cameras are drawn, in pencil**: what each printer's own camera would
    see, from the print's G-code, where the printer is in it, and the real
    camera's place and lens. Nobody takes a drawing for a real printer's video,
    and nothing has to be filmed. The X1 Carbons and the Voron have one. The
    app gets the pictures as it does a webcam's.

### Slicing in the demo

The browser engine already sliced without the server, but three steps around
it were the server's: merging the profiles, reading the sliced package, and
the G-code check. They're now a crate of their own, `crates/core`, which the
server uses and `crates/demo` compiles to WebAssembly (`wasm32-wasip1`) for
the service worker. Not written again in JavaScript, and the check's verdict
isn't faked.

### Hosting

- A Worker of its own with only static assets (`farmslicer-demo`), at
  demo.farmslicer.com, like the project site (a separate repo,
  `farmslicer.com`). Its own hostname because the app owns its paths
  (`/api`, `/wasm`, `/jobs`), and the service worker its scope.
- `_headers` sends COOP `same-origin` and COEP `require-corp`, as the server
  does: the multithreaded engine needs them.
- Deployed by this repo's CI (the `demo` job), with the `wasm-engine` artifact
  and the image it has just built. Workers Builds would have to build the
  engine from scratch.
- `cf` uploads it, as for the project site. `cf` has no local server for
  static files, so the browser tests run on `wrangler dev`.
- Needs, each with the maintainer's OK: the Worker and the hostname in the
  ops repo, and one scoped deploy token in this repo's `demo` environment
  (usable from `master` only).

## Steps

1. [x] The maintainer's yes to the design, and "Compare with..."
2. [x] `record/`, and a recording
3. [x] Demo mode: the backend, the clock printers, the strip, Start over
4. [x] The shared crate, and slicing in the demo
5. [x] Playwright, against the built demo: each page opens with no 501 and
   no console error; follow, pause and stop the print; send a plate; compare;
   slice; download
6. [x] Hosting, and the first deploy
   - [x] The `demo` job in `build.yml`
   - [x] A trial of it, run by hand on the branch: run 53116179990, 50 min,
     passed. It stops before the deploy, and publishes only an image with the
     commit's tag
   - [x] The ops entry: the Worker and demo.farmslicer.com exist
   - [x] The deploy token: account-owned, scope "Specified Workers" →
     `farmslicer-demo`, role Editor, no expiry. In the `demo` environment here,
     `master` only, as `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
     Another Worker refuses it (403)
   - [x] Merged to `master` (822a661), which also ships the app. Run 53122128463
     deployed it and passed its tests against the live one
7. [x] "Try the demo" on farmslicer.com, and "(coming soon)" out of this repo's
   README
8. [x] The pencil cameras (`web/demo/page/camera/`)
   - [x] The drawing, the stand-in for the WebSocket, and tests
   - [x] In the app itself: "Camera view" only for printers that have a camera
   - [x] On `master`, deployed, and looked at live (2027-01-01, `678c740`)

Later, maybe: the Slice page opening with a sliced model and its versions in
the history.

Done before: "Source code" is linked on every page (AGPL section 13).

## Findings

2026-12-31, from 23a211c:

- The server has 191 routes. The pages the demo needs (printers, jobs,
  prints, queue, projects, slice) use a fraction of them.
- Drawing a camera's picture (1320×810, Intel laptop graphics, 2027-01-01): 74
  ms, of which 42 are the browser making a JPEG, 16 the solids, and 15 the
  pencil. The live view runs at about 9 a second, and a preview takes 37 ms.
  The first picture takes almost a second more, for the graphics card's
  programs.
- The cameras need WebGL in a Web Worker. Playwright's WebKit for Linux has none
  (`getContext("webgl2")` is null there), and the cards say "The demo can't show
  this printer's camera in this browser." Safari has it since 17, by MDN's
  tables and WebKit's own build settings; not tried on a real one.
- There's no API client to swap: pages call `fetch` directly, G-code is read
  in a worker, thumbnails are `<img>`, status is an `EventSource` and cameras
  a `WebSocket`. Hence a service worker, not a fake client.
- **Mock Service Worker answers in the page**, not in its worker: 3.0.13
  passes a web worker's request to a page only while one is visible
  (`resolveMainClient`), else to the network. With a worker of our own there's
  one copy of the state for all tabs, and no dependency. WebSockets are what
  it costs.
- The engine fits static hosting: 10.0 MB (`st`) and 10.7 MB (`mt`), and
  Workers takes files up to 25 MiB. G-code is stored gzipped.
- The whole demo is about 52 MB; a visitor downloads what the pages they open
  need.
- `vite preview` drops the COEP header on a 304, which stops the engine in
  WebKit. `wrangler dev` (and Cloudflare) sends `_headers` with a 304 too.
- Slicing "Cable clip" in Chromium: about 3 s with a graphics card, 50 s
  without one (CI), nearly all of it drawing the preview.
- Playwright's WebKit for Windows crashes while slicing. Safari itself hasn't
  been tried.
- The same answers as the server's: `web/test/demo-backend.test.ts` compares
  them route by route with the recording.

Bugs in the app itself that the demo's browser tests found, fixed here:

- **A page slower than its poll never changed.** `useJson` dropped every
  answer that came after the next poll had started, so a slow page showed its
  first answer for good.
- **Slicing in the browser hung at "5% · Slicing" on any computer with more
  than 16 threads**, in every browser. libslic3r waits at its first parallel
  step for as many threads as the computer has
  (`name_tbb_thread_pool_threads_set_locale`), and the engine allows 16.
  Measured on a 24-thread computer: limited to 4, 12, 15, or 16 threads it
  finishes, with all 24 it never does. The engine now slices in an arena of
  its own size, and finishes there in about 5 s.

Testing in a container like GitHub's runner (4 cores, no graphics card):

- Firefox on Linux has no WebGL without a display ("AllowWebgl2:false"):
  `xvfb-run -a`.
- Drawing is slow there: two slices side by side take 12 to 29 s on 2 cores,
  so the tests that draw have long limits.
- Firefox counts the computer's threads, not the ones it may use, so limiting
  cores doesn't hide the bug above there as it does in Chromium.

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
