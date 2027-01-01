# The public demo

[demo.farmslicer.com](https://demo.farmslicer.com) is the real web app with a
backend that runs in the visitor's own browser: a service worker answers
`/api/*`, the printers are simulated, and slicing is the app's own WebAssembly
engine. There's no server, no sign-in, and nothing shared between visitors.

Why it's made this way: [plans/demo.md](../../plans/demo.md).

## How it works

- **`record/`** makes the data. `record.sh <image>` starts a FarmSlicer image
  on a network with no way out, beside the fake printers of `tests/`, sets up a
  farm through the API, really slices the models, and saves what the API
  answers (`recording/`, not committed). CI records from the image it has just
  built, so the demo can't drift from the server.
- **`worker/`** is the backend, `/sw.js` in place of the app's own service
  worker. It starts from the recording, with every date moved to now, and keeps
  what the visitor changes in IndexedDB (`farmslicer-demo`).
  - `clock.ts`: a printer is a clock. Its layer, temperatures, and place in the
    file are worked out from when the print began, so a reload, a second tab, or
    a stopped worker loses nothing. The two prints under way go at a real
    printer's pace; what the visitor sends takes a bit over a minute.
  - `core.ts` runs `crates/demo`, the server's own Rust (`crates/core`) as
    WebAssembly: profiles, sliced packages, the G-code check, and how a plate
    suits a printer. None of that is written twice.
  - It starts over a day after the first visit, when a new demo is deployed
    with other data, or when asked ("Start over").
- **`page/`** shows the strip across the top, and waits for the worker before
  starting the app.
- **`page/camera/`** draws what the printers' cameras would see, in pencil. A
  service worker can't answer a WebSocket, which is how the app gets a camera's
  pictures, so `socket.ts` puts itself in front of `WebSocket` for those
  addresses. Behind it, a Web Worker asks the service worker what's on the bed
  (`GET /api/demo/cameras/{id}`, `worker/cameras.ts`) and sends JPEGs, as a
  printer with a simple webcam does, so the app doesn't know.
  - `pose.ts` places the head and the bed by the print's own G-code.
    `chambers.ts` has the insides of an X1 Carbon, seen from its real camera's
    place and through its lens (`src/printerCameras.ts`), so the 3D model still
    lines up with it, and of a Voron, whose camera's place is made up.
  - `easel.ts` draws in two passes: what's where (`solids.ts`, `print.ts`), then
    the pencil (`pencil.ts`).
  - `turns.ts` decides who gets the next picture: one at a time with a rest
    after each, smaller ones where drawing is slow, and none for a page nobody
    sees or a preview in which nothing moves.
- **`vite.ts`** is the build (`vite build --mode demo`). The normal build fails
  if any of this folder's code ends up in it.

What it can't do is refused in words (a 501 with a message the app shows):
slicing on the server, uploads, changing projects, accounts, sharing. Nothing
records the cameras, so there are no recordings or timelapses. An `/api` read
without an answer gets a 501, logs a console error, and fails the browser
tests.

## Build and run it

From the repo root, with Docker, Bun, Node, and Rust:

```sh
# The slicing engine: from an image, or wasm/build.sh
docker run --rm --entrypoint tar ghcr.io/cinderblock/farmslicer:latest -C /app/dist/web -cf - wasm | tar xf - -C web/public
# The data (a few minutes)
web/demo/record/record.sh ghcr.io/cinderblock/farmslicer:latest
# The backend
rustup target add wasm32-wasip1
cargo rustc -p farmslicer-demo --profile demo --target wasm32-wasip1 --crate-type cdylib
# The notices the build ships
node scripts/third-party-notices.mjs

cd web && bun install && bun run build:demo   # dist/demo
cd demo && bun install && bun run serve       # http://127.0.0.1:4174
```

It has to be that address, or HTTPS: browsers allow service workers nowhere
else.

## Tests

- `web/test/demo-*.test.ts` (`bun test` in `web/`): the clock, where the
  cameras' drawings have things, and the backend's answers against the real
  server's, route by route. That last one is skipped without a recording.
- `e2e/` (`bun run test` in `web/demo/`): the built demo in Chromium, Firefox,
  and WebKit, served as Cloudflare does. With
  `DEMO_URL=https://demo.farmslicer.com` it tests the live one. Without a
  graphics card the slicing test takes a minute or more, nearly all of it
  drawing, and Firefox on Linux needs a display to draw at all (`xvfb-run -a`).
  Playwright's WebKit for Windows crashes in it.
  The cameras need WebGL in a Web Worker: Safari has it since 17, WebKit for
  Linux doesn't, so their test is skipped there.

## Hosting

A Cloudflare Worker with static assets only (`cloudflare.config.ts`), deployed
by the `demo` job of `.github/workflows/build.yml` after each image built from
`master`. Its token and the account's ID are secrets of the `demo`
environment, for `master` only; the token can edit this one Worker and nothing
else, so the Worker and its hostname have to be there first.
`public/_headers` has what the app's own server sends.

## Models

- [3DBenchy](https://www.3dbenchy.com) by Daniel Norée and Paulo Kiefe, CC0 1.0.
- The others are ours, made by `record/models.ts`.
