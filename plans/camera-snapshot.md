# A still picture from a printer's camera

## Goal

An agent with only an API key can get a current picture from a printer's camera, over REST and MCP, and see whether the bed is empty before it starts a print. No browser.

## Decisions

- `GET /api/printers/{id}/snapshot` returns the JPEG; `X-Taken-At` is when the frame reached the server (UTC). The MCP tool `get_printer_snapshot` returns the same picture as image content, with `taken_at` as text.
- **Fresh or nothing.** The feed's backlog (what a new viewer gets at once) is never used: only a frame that arrives after the request counts. A camera that sends nothing for 20 seconds, fails, or shows one flat shade is an error (502, with the reason). A printer without a camera is 404.
- **Full size always**, so there is no size option. JPEG cameras' frames pass through untouched.
- **Decoder: `openh264`** (Cisco's OpenH264, BSD-2-Clause, compatible with the AGPL). Its crate builds the C++ from source with the compiler the image already has, and with MSVC on Windows (tried 2026-12-28, 1 minute). No system package, no ffmpeg. Only key frames are decoded, one per request, so its speed doesn't matter (about 0.1 s).
- Colours are converted in `still.rs`, not by the crate: it assumes limited-range video, and X1C and H2D send full range, so dark plates would turn black.
- Access is the live camera's: whoever can sign in or holds a personal API key. Integration keys reach neither, and don't see the tool.
- The tool's result has no `structuredContent`: some MCP clients show only that when it's there.

## Findings

- X1C (1760x1080) and H2D (1680x1080), 2026-12-28: H.264 High, level 4.1, full range, a key frame every second, no B-frames, one slice.
- The RTSP feed had no stall limit: a printer that went silent kept its dead feed for as long as anyone kept asking. It now ends after 15 seconds of silence, like the other kinds.
- A good picture doesn't always settle it. On the deployment (2026-12-29) the H2D's finished part was plain to see, but the X1C's dark plate, lowered to the bottom after a print, was nearly black. The detail is in the JPEG, though: six times brighter, the plate shows. The tool's description says not to guess then, and the skill says what to do instead.

## Steps

- [x] `src/camera/still.rs`, the route, the MCP tool, WebMCP passing pictures on
- [x] Unit tests (decoding, freshness, blank and broken pictures), e2e in `sdcp`, `mcp`, and `prusalink`
- [x] The whole RTSPS and port-6000 chains against `tests/fake-printer` (2026-12-28): a cold snapshot takes 1.3 s, a warm one up to one key-frame interval; a paused camera fails after 15 s with "the camera stopped sending"
- [x] Real key frames from an X1C and an H2D decode to the same picture as ffmpeg's
- [x] Live on the deployment: a snapshot of a real X1C and H2D over REST and MCP (2026-12-29: X1C 1760x1080 in 0.5 s, H2D 1680x1080 in 0.4 s, each frame newer than its request)
- [x] The printing skill (another repo) uses the tool instead of a browser (2026-12-29)

## Not to do

- No old picture as a fallback, not even marked as old.
- No "is the bed empty" verdict from the server: whoever asks looks at the picture.
