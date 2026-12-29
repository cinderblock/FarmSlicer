# Watch a print: video and layers together

## Goal

Get from a printer's live camera to the layer view next to the video in one
click, and never show the model twice. Asked for on 2026-12-21.

## Decisions already made (don't re-ask)

- One switch, Video | Both | Layers, on the print page and in the printer's
  camera window (`components/WatchSwitch.tsx`).
- Comparing (the swipe between video and model) shows the video alone. The
  switch then says Video, and choosing Both or Layers ends the comparison.
- Since 2026-12-28 (asked for): no Compare button. Every video has the
  divider, waiting at its right edge: the player, the camera window, and the
  printer cards' previews. Moving it at all loads the model; if there is
  none it goes back to the edge and says why. Printers whose camera hasn't
  been measured still have no divider.
- Since 2026-12-29 (asked for): on live video, the divider only shows while
  the printer is printing (`isBusy`: preparing and paused too). Recordings and
  timelapses keep it.
- Since 2026-12-29 (asked for): the model over the video also shows what's still
  to print, faintly. Not the preview's ghost: from the camera, its see-through
  layers added up to a solid block that hid the layer being printed. This one
  keeps the brightest line instead (`ViewRange.ghost` "flat").
- From Both, the layers step aside when the divider is let go, not while it's
  dragged, and return when it goes back to the edge.
- Videos have the shape of the camera's picture (X1C 1.63, H2D 1.56), not
  16:9, so there are no black bars. Only full screen can still have them.
- The print page opens on the link's `?view=`, else, for a print under way,
  on this browser's last choice, else on Layers. A print that's over opens
  on Layers, so looking through old prints doesn't ask printers for videos.
- The camera window always opens on Video and asks for the G-code only once
  Both or Layers is picked, or the divider moved. It stays live only:
  recordings are on the print's page.
- On narrow screens Both puts the video above the layers. The design review
  suggested dropping Both there; stacking was what the maintainer agreed to.
- Next to a video the preview's side panel is folded behind "Legend"
  (not "Details": the page has "Job details").

## How it works

- `preview/usePrintLayers.ts`: what the preview of a print needs (file, bed,
  colours, where the printer is), for the page and the camera window.
- `components/PrintWatch.tsx`: the page's switch, player, and preview. The
  preview stays mounted while hidden; the player doesn't, so on Layers no
  camera feed runs.
- `GcodePreview`'s `folded`: fills its box, short readout, panel over the view.

## Progress

- [x] Design review by Gemini 4 Neon (2026-12-21)
- [x] Built, on the page and in the camera window
- [x] tsc, lint, unit tests
- [x] Headless Chromium with a stand-in API: 1440, 2560, and 390 px
- [x] Gemini 4 Neon review of screenshots and wording (2026-12-21)
- [x] Push to master (maintainer's OK, 2026-12-21)
- [x] The divider on every video, and no black bars (2026-12-28): tsc, lint,
      unit tests; headless Chromium with a stand-in API and pictures of the
      real sizes, 1440, 1100x520, and 390 px
- [x] No divider while nothing prints (2026-12-29): tsc, lint, unit tests;
      cards, camera window, and print page rendered in each printer state
- [x] What's still to print, over the video (2026-12-29): tsc, lint, unit tests;
      headless Chromium, X1C and H2D cameras, small and 200 mm tall prints at
      0, 10, 50, and 90%
- [ ] After deploying: a real running print, and an iPhone
