# Desktop slicers and agents send work to FarmSlicer

## Goal

Let people who slice on their desktop send the result straight to FarmSlicer,
with no export and manual upload. Then let AI agents do the same, and more.

1. **OctoPrint-compatible upload adapter** (this step). OrcaSlicer,
   PrusaSlicer and SuperSlicer can all send to an "OctoPrint" print host.
   FarmSlicer answers the two calls they make, so a sliced plate becomes a
   job, and "Upload and print" also puts it in the print queue.
2. **Server-side MCP endpoint** (next). Tools for agents (Claude Code and
   similar), on the same internal calls, authenticated with API keys.
3. **WebMCP** (`navigator.modelContext`, later). Tools for agents in the
   user's browser. Wait until the spec settles.

## Environment / context

- OrcaSlicer v2.4.2 (our submodule): `extern/OrcaSlicer/src/slic3r/Utils/OctoPrint.cpp`.
  - Test: `GET <host>/api/version`. It needs JSON with `api`, and `text`
    starting with "OctoPrint". Orca runs this before every upload too.
  - Upload: `POST <host>/api/files/local`, multipart: `print` ("true"/"false"),
    `path` (the folder typed in the upload dialog), `plateindex` (1-based,
    sent with `use_3mf`), `file`. Auth header: `X-Api-Key`.
  - Errors are shown as `HTTP <status>: <body>`, so the adapter answers
    errors in plain text.
  - `<host>` may carry a path: Orca appends `api/...` to whatever URL is set.
- Bambu printers in Orca: Printer settings → Basic information → Advanced →
  **Use 3rd-party print host** (`bbl_use_printhost`) and **Use 3MF instead
  of G-code** (`use_3mf`, sends a `.gcode.3mf`).
- Bambu Studio has no equivalent for Bambu printers; its Send goes through
  Bambu's closed network plugin. Not pursued.

## Decisions already made (don't re-ask)

- Do the OctoPrint adapter first, then server MCP, WebMCP later (the user
  agreed 2026-11-13).
- The adapter lives under `/api/octoprint/`, so the host URL in the slicer is
  `https://<farm>/api/octoprint`. Under `/api` it gets `auth::require_auth`,
  the remote-access rules and the body limit for free.
- `X-Api-Key: fsk_...` is accepted everywhere `Authorization: Bearer` is
  (the same key, another header).
- "Upload and print" means "queue it", not "start on some printer": the
  queue and the send modes (`src/dispatch.rs`) decide where it prints.
- The upload goes through the same code as `POST /api/uploads` (zipcheck,
  inspection, upload policy, quotas, G-code check).

## Plan / steps

1. [x] Plan doc.
2. [x] Extract `prints_api::store_upload` from `upload_package`, and
   `queue_api::enqueue` from `add_entries`.
3. [x] `src/print_host.rs`: `GET /api/octoprint/api/version`,
   `POST /api/octoprint/api/files/local`.
4. [x] `auth::bearer_from_request` accepts `X-Api-Key`.
5. [x] `integration::allows`: the two routes for integration keys
   (`projects:write` for the upload; queueing refused for them).
6. [x] e2e test `tests/print-host-e2e.mjs`.
7. [x] Account page: "Send from your slicer" with the host URL and the
   settings to tick; README; changelog.
8. [x] Server MCP endpoint (design below).
   1. [x] `src/mcp.rs`: JSON-RPC over Streamable HTTP at `POST /api/mcp`.
   2. [x] Tools forward to the REST routes (internal `oneshot` on the
      protected router, with the caller's headers).
   3. [x] `integration::allows`: `/api/mcp` for any key; tools/list filtered
      by what the key reaches.
   4. [x] e2e test `tests/mcp-e2e.mjs`; Account page "Connect an agent";
      README; changelog.
9. [x] WebMCP: the signed-in page registers the MCP tools with the
   browser (`web/src/webmcp.ts`), calls run on the server with the session
   (`GET /api/mcp/tools`, `POST /api/mcp/call`).
10. [x] Folder → group: the slicer dialog's folder picks the group a job
    is charged to (the user said yes, 2026-11-14): `print_host::
    group_for_folder`, out of `Viewer::chargeable` (active memberships; an
    integration key: its own group). Whole path or a name only one group
    has, any case, `/` or `\`; unknown = 400 listing the groups; empty =
    personal.
11. [ ] MCP tools for slicing and uploads, if agents need them (not asked for).

## MCP design (step 8)

- **Transport**: MCP Streamable HTTP, stateless. `POST /api/mcp` takes one
  JSON-RPC message (or a batch) and answers `application/json`; no SSE
  stream, no `Mcp-Session-Id`. `GET`/`DELETE` answer 405, as the spec
  allows for a server without a stream. Notifications and responses from
  the client get 202. Protocol versions: 2025-11-25, 2025-06-18,
  2025-03-26 (the client's if we know it, else the newest).
- **Auth**: an API key only (`Authorization: Bearer fsk_…` or `X-Api-Key`),
  never a session cookie: no cross-site requests riding a browser session.
  The usual `require_auth` applies (remote rules, integration scopes).
  Claude Code: `claude mcp add --transport http farmslicer
  https://<farm>/api/mcp --header "Authorization: Bearer fsk_…"`.
- **Tools are REST calls**: each tool runs one or more requests through the
  protected router itself (`tower::ServiceExt::oneshot`), carrying the
  caller's headers. So a tool can do exactly what the key can do over REST,
  with the same checks, and nothing new to keep in sync. Outputs are
  trimmed for an agent's context (no `config_json`, plates summarised).
- **v1 tools**: whoami, list_printers (merged with live status), list_jobs,
  get_job, list_queue, queue_plates, cancel_queue_entry, list_prints,
  control_print, list_projects, get_project, create_project,
  add_project_item. Annotated read-only / destructive.
- **Not in v1**: slicing (`POST /api/jobs` is multipart with models) and
  uploads (binary): an agent with a file uses `POST /api/uploads` or the
  OctoPrint host with the same key; the server's `instructions` say so.

## WebMCP design (step 9)

- Spec state (2026-11-14): W3C Web Machine Learning CG draft dated
  2026-11-13. `document.modelContext.registerTool(tool, {signal})`; the
  tool has `name`, `title`, `description`, `inputSchema`, `execute(input)`
  and `annotations` (`readOnlyHint`, `untrustedContentHint`,
  `consequentialHint`). Aborting the signal unregisters. It moved from
  `navigator` to `document` in May 2026, and `provideContext`/
  `clearContext` are gone; `webmcp.ts` also takes `navigator.modelContext`
  and a returned `unregister()` handle for older builds. Chrome has it as
  an origin trial; we haven't signed up for one, so it works where the
  browser turns it on (flag, or an agent built into the browser).
- One source of tools: the page lists them from the server and each call
  runs there, so WebMCP and MCP can't drift apart.
- Session calls are safe from other sites: `POST /api/mcp/call` takes only
  `application/json` (a cross-origin fetch needs a preflight nobody
  answers) and refuses `Sec-Fetch-Site: cross-site`/`same-site`. Integration
  keys can't reach these two routes (`integration::allows` lists only
  `/api/mcp`).
- Every tool is marked `untrustedContentHint` (job, project and printer
  names are free text), and every non-read-only tool `consequentialHint`.

## Findings / gotchas

- Orca's "All plates" send still uploads with the current plate's
  `plateindex`; the bundle carries every plate. So `plateindex` names a
  plate to queue only when the package actually has that plate.
- A refusal from `auth::require_auth` (e.g. a read-only integration key)
  answers before the multipart body is read, so a client still streaming
  the body gets EPIPE. This is the known `ISSUES.md` entry about
  `printers-e2e.mjs`. The e2e test builds the form in full first, as curl
  does, and the real slicers use curl.
- Not yet tried with a real OrcaSlicer: the e2e test replays the requests
  from `OctoPrint.cpp`.
- MCP: `GET /api/jobs/{id}/parts` gives part keys (`model:N`,
  `object:<name>`), but `POST /api/projects/{id}/items` takes `model` (an
  index) or `part` (an object name), not the key. `add_project_item`
  translates the key; passing the key straight through gave "the job has
  no such part".
- MCP: the router's error type is `Infallible`, so `oneshot` can't fail
  (`let Ok(res) = ...`).
- Running a test server by hand on buildhost needs
  `FARMSLICER_ORIGINS=http://localhost:<port>` (passkey setup checks the
  origin) and the test pointed at `localhost`, not `127.0.0.1`.

## Progress log

- 2026-11-13: researched Orca's client; plan written.
- 2026-11-13: adapter done: `src/print_host.rs`, `X-Api-Key`, integration
  allowlist, `tests/print-host-e2e.mjs` (passes on buildhost, with the
  integration and queue suites and `cargo test`), Account page section,
  README, changelog.
- 2026-11-13: MCP endpoint done: `src/mcp.rs`, 13 tools,
  `tests/mcp-e2e.mjs` (passes on buildhost with print-host, integration,
  queue and projects suites, `cargo test` 185), Account page "Connect an
  AI agent", README, CLAUDE.md, changelog.
- 2026-11-14 1:10 AM PST (09:10Z): pushed (`1e4e654`), CI image built;
  Renovate deploys it in its next app window (7-8 AM PST).
- 2026-11-14: WebMCP done: `src/mcp.rs` page routes, `web/src/webmcp.ts`,
  `web/test/webmcp.test.ts`, e2e checks in `tests/mcp-e2e.mjs` (passes on
  buildhost with print-host and integration, `cargo test` 189; checked on a
  clean `HEAD` copy because another thread's uncommitted permissions work
  doesn't build yet). Account page, README, CLAUDE.md, changelog.
- 2026-11-14: folder → group done (`src/print_host.rs`, unit test,
  `tests/print-host-e2e.mjs`), Account page, README, changelog. A group's
  creator who isn't a member can't charge it, so its name as the folder
  is refused for them, as the Slice page's group picker would.
- 2026-11-14 2:34 AM PST (10:34Z): deployed `72d2df0` on request, ahead of
  Renovate's window: ops `b4419e7e` pins it, Server Deploys run 43585814884
  passed, `/version.json` on buildhost says `72d2df0`, and `/api/mcp`,
  `/api/mcp/tools` and the OctoPrint host answer 401 without credentials.
- 2026-11-14: live MCP check on production, from the owner's signed-in
  Chrome on the LAN: a temporary personal key made and revoked there (it
  never left the page). No key = 401; initialize (2025-06-18), initialized
  = 202, tools/list = all 13; whoami (owner), list_printers (4),
  list_jobs, list_queue, list_projects all fine; `/api/mcp/tools` = 200
  with the session. That Chrome has no `document.modelContext`, so WebMCP
  itself is still untried.
- [ ] Try WebMCP in a browser that has it (manual).
- [ ] Try the adapter from a real OrcaSlicer against the dev instance (manual).
- [ ] Try the MCP server from a real Claude Code against the dev instance
  (manual).

## Open questions for the user

(none open: folder → group answered yes on 2026-11-14, now step 10)

## Things not to do

- Don't fake a Bambu printer for Bambu Studio (MQTT/FTPS + their cert and
  authorization checks): fragile, and it breaks with their updates.
- Don't send a "print" upload straight to a printer: the queue decides.
