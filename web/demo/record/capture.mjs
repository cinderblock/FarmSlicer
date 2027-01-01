// Starts the prints that are "running", then saves what the server answers
// the visitor: JSON in recording.json, G-code, models and pictures beside it.
//
//   node web/demo/record/capture.mjs http://localhost:9337 <notes.json> <folder to write to>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { until } from "../../../tests/farm-lib.mjs";
import { BASE, Client } from "../../../tests/lib.mjs";
import * as farm from "./farm.mjs";

const [, , , notesFile, out] = process.argv;
const notes = JSON.parse(readFileSync(notesFile, "utf8"));
const visitor = new Client();
visitor.cookie = notes.cookies[farm.VISITOR];
const owner = new Client();
owner.cookie = notes.owner;

const fakes = await farm.startPrinters({ printSeconds: 1_000_000 });
const stateOf = (name) => (all) => all?.find((s) => s.printer_id === notes.printers[name])?.state;
for (const name of Object.keys(fakes)) {
  const all = await until(owner, "/api/printers/status", (l) => ["IDLE", "FINISH"].includes(stateOf(name)(l)));
  if (!["IDLE", "FINISH"].includes(stateOf(name)(all))) throw new Error(`${name} isn't ready: ${JSON.stringify(all)}`);
}

// ---- the running prints --------------------------------------------------------------
const running = [];
for (const r of farm.RUNNING) {
  const printer = notes.printers[r.printer];
  const bambu = farm.BAMBU[r.printer];
  if (bambu) {
    await owner.patch(`/api/printers/${printer}`, farm.WHOLE_BAMBU);
    await until(owner, "/api/printers/status", (l) => l.find((s) => s.printer_id === printer)?.ams?.[0]?.trays?.[0]?.name === "PLA Basic");
  }
  const sender = new Client();
  sender.cookie = notes.cookies[r.by];
  const sent = await sender.post(`/api/jobs/${notes.jobIds[r.job]}/print`, { printer_id: printer, plate: 1 });
  if (sent.status !== 201) throw new Error(`${r.job} on ${r.printer}: ${JSON.stringify(sent.json)}`);
  const print = await until(owner, `/api/prints/${sent.json.id}`, (p) => p.status === "printing" && p.started_at);
  if (print.status !== "printing") throw new Error(`${r.job} on ${r.printer}: ${print.status}: ${print.error}`);
  if (bambu) {
    // The container printer would finish in seconds. The one that only has a
    // status link carries on as if it had been printing this all along.
    const live = (await owner.get("/api/printers/status")).json.find((s) => s.printer_id === printer);
    fakes[r.printer].push({
      ...bambu.report,
      gcode_state: "RUNNING",
      mc_percent: 1,
      layer_num: 1,
      total_layer_num: 100,
      subtask_name: live.job_key,
      gcode_file: live.job_file,
      ams: { ...bambu.report.ams, tray_now: "0" },
    });
    await owner.patch(`/api/printers/${printer}`, { address: fakes[r.printer].address, serial_number: bambu.serial });
    await until(owner, "/api/printers/status", (l) => stateOf(r.printer)(l) === "RUNNING");
  }
  running.push({ print: sent.json.id, printer });
}
const active = (await visitor.get("/api/prints?active=1")).json;
if (active.length !== farm.RUNNING.length) throw new Error(`${active.length} prints are running: ${JSON.stringify(active)}`);

// ---- what the pages ask for ----------------------------------------------------------
mkdirSync(join(out, "files"), { recursive: true });
const answers = {};
const files = {};
/** Everything that went wrong, said at once at the end. */
const wrong = [];

async function get(path) {
  const res = await fetch(BASE + path, { headers: { cookie: visitor.cookie } });
  return { status: res.status, type: res.headers.get("content-type") ?? "", name: res.headers.get("content-disposition"), body: Buffer.from(await res.arrayBuffer()) };
}
async function json(path) {
  const r = await get(path);
  if (!r.type.startsWith("application/json")) {
    wrong.push(`${path}: HTTP ${r.status} ${r.type}`);
    return [];
  }
  answers[path] = { status: r.status, body: JSON.parse(r.body.toString("utf8")) };
  return answers[path].body;
}
/** Large text is stored gzipped (`gzip: true`): static hosts cap the size of a file. */
async function file(path) {
  const r = await get(path);
  if (r.status !== 200) return void wrong.push(`${path}: HTTP ${r.status} ${r.body}`);
  const gzip = r.type.startsWith("text/") || !/zip|image|3mf/.test(r.type);
  const data = gzip ? gzipSync(r.body, { level: 9 }) : r.body;
  const name = `${createHash("sha256").update(data).digest("hex").slice(0, 16)}.bin`;
  writeFileSync(join(out, "files", name), data);
  files[path] = { file: name, type: r.type, disposition: r.name, bytes: r.body.length, gzip };
}

for (const path of [
  "/api/auth/status",
  "/api/status",
  "/api/me",
  "/api/me/usage",
  "/api/me/api-keys",
  "/api/me/passkeys",
  "/api/me/sessions",
  "/api/me/notifications",
  "/api/roles",
  "/api/printers",
  "/api/printers/status",
  "/api/printer-protocols",
  "/api/printer-reports?open=1",
  "/api/printer-access/mine",
  "/api/profiles/machine-models",
  "/api/profiles/machines",
  "/api/custom-profiles",
  "/api/prices",
  "/api/outcome-reasons",
  "/api/labels",
  "/api/pools",
  "/api/jobs",
  "/api/prints?limit=200",
  "/api/queue",
  "/api/projects",
  "/api/slices",
  "/api/folders",
  "/api/groups",
  "/api/shares/mine",
  "/api/guide",
  "/api/inventory",
  "/api/inventory/alerts",
  "/api/inventory/catalog",
  "/api/inventory/spools",
  "/api/inventory/orders",
  "/api/inventory/usage",
  "/api/mcp/tools",
])
  await json(path);

for (const machine of farm.MACHINES) {
  for (const kind of ["processes", "filaments"]) await json(`/api/profiles/${kind}?machine=${encodeURIComponent(machine)}`);
}
for (const job of answers["/api/jobs"].body) {
  const full = await json(`/api/jobs/${job.id}`);
  await json(`/api/jobs/${job.id}/parts`);
  await file(`/api/jobs/${job.id}/gcode`);
  await file(`/api/jobs/${job.id}/thumbnail`);
  for (const m of full.models ?? []) await file(`/api/jobs/${job.id}/models/${m.idx}`);
}
for (const slice of answers["/api/slices"].body) await file(`/api/slices/${slice.id}/download`);
for (const print of answers["/api/prints?limit=200"].body) await json(`/api/prints/${print.id}`);
for (const project of answers["/api/projects"].body) await json(`/api/projects/${project.id}`);
for (const spool of answers["/api/inventory/spools"].body.spools ?? answers["/api/inventory/spools"].body) {
  await json(`/api/inventory/spools/${spool.id}`);
}

for (const [path, a] of Object.entries(answers)) if (a.status !== 200) wrong.push(`${path}: HTTP ${a.status} ${JSON.stringify(a.body)}`);
if (wrong.length) throw new Error(`the server refused:\n  ${wrong.join("\n  ")}`);
writeFileSync(
  join(out, "recording.json"),
  JSON.stringify({ recorded_at: new Date().toISOString(), running, job_keys: notes.jobIds, answers, files }),
);
console.log(`${Object.keys(answers).length} answers, ${Object.keys(files).length} files`);
process.exit(0);
