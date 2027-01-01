# web: the React app

Rules and traps for the frontend. What each file is:
[docs/architecture.md](../docs/architecture.md).

- Unit tests: `bun test` (`test/`, outside `src` so `tsc -b` skips them).
- Lint: `bun run lint` (oxlint, `.oxlintrc.json`, the React Compiler rules
  included). Warnings fail it, and CI runs it. Silence a finding with
  `// oxlint-disable-next-line react/exhaustive-deps`.

## Controls and styles

- Use the tokens at the top of `src/index.css`, never raw colours. The
  camera is always dark; the 3D views are too, unless someone sets them to match
  the site. What three.js draws takes its colours from `viewer/palette.ts`
  (`useViewerColors`): check both themes.
- Use `components/Choice.tsx`, `FormFields.tsx` and `Fields.tsx`. No page has a
  native `<input>`, `<select>`, `<textarea>` or colour input; hidden file
  inputs are the exception. "" is a valid option id.
- Tooltips are `components/Tip.tsx`. Never `title=`: the linter refuses it on
  elements and links (`forbid-dom-props`, `forbid-component-props`); on our own
  components it's a heading. No tips on links: their words say where they go.
- A control that changes without an input event (a list, a date) calls
  `noteEdit` (`appUpdate.ts`), so an update doesn't reload over it.
- An input's `pattern` runs under the regex `v` flag: escape a literal `-` in a
  class, or the browser silently ignores the pattern.
- Every link to a sliced plate comes from `src/links.ts`.
- `console.error` and `console.warn` are wrapped (`src/errorReporting.ts`). The
  wrappers call the original first: never filter console output. DevTools links
  those messages to the wrapper; expand the stack for the real caller. A build
  without libslic3r reports every server slice as "server slice failed".

## Phones (`plans/mobile.md`)

- Below 800 px the sidebar is a drawer behind `.topbar`
  (`components/Layout.tsx`).
- A list table is `data-table cards`, its cells labelled with `data-label`
  (`cell-title`, `cell-select`, `cell-actions` for those). Other tables stay
  tables.
- Touch rules go under `(max-width: 800px), (pointer: coarse)` or
  `(hover: none)`. Fields stay >= 16 px: iOS zooms into smaller ones.
- A viewer panel's last row is `placement-foot`: on phones it stays in view.
- Check a new page at 360 px wide.

## 3D view and preview

- No camera damping, on purpose: CAD-style direct control.
- The canvas is a React root of its own and gets props a frame late. Tools that
  need current settings read them through a ref (`PaintTool.tsx`).
- Keys pressed in number fields, sliders, lists and menus never reach the 3D
  view's shortcuts (`takesKeys` in `ModelViewer.tsx`).
- A sliced file always names a colour per filament, but it may be a
  placeholder. Pass the real ones (`jobConfig.ts`); null means not known.

## Data and settings

- Options and types in `src/data/settings-schema.json` must be libslic3r's own
  (`PrintConfig.cpp`): an unknown value silently becomes the default. The
  server compiles it in too.
- The Slice page defaults a support base to the part's filament. Another one
  changes filament on every layer with supports (a small PLA-CF part on an X1C:
  43 min with its own base, 3 h with a PLA one).
- Models kept in a browser (IndexedDB) are never pruned there, even when their
  jobs are deleted.
- `model/load.ts` must write the same bytes for the same model: kept models are
  found again by SHA-256.

## The public demo ([web/demo](demo/README.md))

- A page that reads a new `/api` route needs an answer in `demo/worker/`, or
  the `demo` job fails: unknown routes are a 501 there. A change the demo can't
  make is refused in words (`demo/worker/api.ts`).
- What only a real server can do is hidden with `DEMO` (`src/demo.ts`). Use it
  sparingly: the demo is the app, not a version of it.

## App shell

- `public/sw.js` has **no fetch handler and no cache** on purpose:
  `appUpdate.ts` needs `index.html` from the network.
- Icons: edit `icons/icon.svg` or `icons/full-bleed.svg`, then run
  `icons/render.sh` (resvg), which writes `favicon.svg` and every PNG. Commit
  them.
- A change people will notice gets a line in `src/changelog.ts` in the same
  commit: for users, not developers; big changes as highlights, small fixes
  summed up in the entry's one `fixes` sentence. A new entry per release day
  (`id` = date).
