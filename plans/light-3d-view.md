# Light 3D view

Goal: the 3D views can follow the site's theme instead of always being dark. Asked for 2026-12-23.

## Decisions

- An Account page setting, "3D views": Dark (default) or Match site, per browser. Dark stays the default because the G-code colours follow OrcaSlicer's, which are made for a dark background.
- The camera, and the print player's camera view over it, stay dark: they're video.
- Meaningful colours (filaments, features, supports, X/Y/Z) keep their hue in both themes.
- The light plate is a mid grey, not white: white filament has to stand out on it.
- The paint brush's ring stays white in both: it's drawn on the part, not the background.

## How

- `web/src/theme.ts`: the choice, `data-viewer="site"` on `<html>`, `useViewerTheme`.
- `web/src/index.css`: the 3D views' dark tokens apply unless `data-viewer="site"`.
- `web/src/components/viewer/palette.ts`: the three.js colours per theme.
- `web/src/components/preview/scene.ts` `setTheme`: on light, beads get darker sides, pale lines are darkened to stand out, ghost lines are dark, and wipes and unretractions are darker.

## Checked

- [x] Types, lint, unit tests.
- [x] Headless Chromium: preview (beads, lines, layers above, travel), switching live, model view (move, rotate, cut, white part), the setting at 1100 and 360 px, kept over a reload.
- [ ] Not looked at in light: the slice comparison and the live view while slicing (same drawing code).
