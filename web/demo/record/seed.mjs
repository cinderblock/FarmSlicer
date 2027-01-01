// Makes the demo farm (farm.mjs) on a new server, through its API: people,
// printers, sliced models, prints and how they came out, a project, a queue.
// Everything happens now; backdate.mjs then puts it in the past.
//
//   node web/demo/record/seed.mjs http://localhost:9337 <models> <notes.json>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../../tests/farm-lib.mjs";
import { Client, register, SoftAuthenticator } from "../../../tests/lib.mjs";
import * as farm from "./farm.mjs";

const [, , , modelsDir, notesFile] = process.argv;
const PLACEHOLDER = { address: farm.NOWHERE, serial_number: "DEMO0000000009", access_code: farm.WHOLE_BAMBU.access_code };

/** The answer's JSON, or an error that says which request failed. */
async function ok(request, what) {
  const r = await request;
  if (r.status < 200 || r.status > 299) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

const fakes = await farm.startPrinters({ printSeconds: 2 });
/** What backdate.mjs and capture.mjs need to know, by id. */
const notes = { jobs: {}, prints: {}, queue: {}, projects: {}, users: {} };

// ---- people --------------------------------------------------------------------------
const owner = new Client();
await ok(register(owner, new SoftAuthenticator(), "/api/auth/setup/start", { username: "owner" }, "/api/auth/setup/finish", "key"), "the owner");
const role = await ok(owner.post("/api/roles", farm.VISITOR_ROLE), "the visitor's role");
const people = { owner };
for (const username of [farm.VISITOR, ...farm.PEOPLE]) {
  const made = await ok(owner.post("/api/users", { username, role: username === farm.VISITOR ? role.id : "user" }), username);
  const token = made.invite_url.split("/invite/")[1];
  people[username] = new Client();
  await ok(
    register(people[username], new SoftAuthenticator(), `/api/auth/invite/${token}/start`, {}, `/api/auth/invite/${token}/finish`, "key"),
    `${username} signs up`,
  );
}
notes.cookies = Object.fromEntries(Object.entries(people).map(([name, p]) => [name, p.cookie]));
notes.owner = owner.cookie;

// ---- printers ------------------------------------------------------------------------
const link = (name) =>
  ({
    Voron: () => ({ address: fakes.Voron.address }),
    MK4S: () => ({ address: fakes.MK4S.address, access_code: farm.PRUSA_PASSWORD }),
    "A1 mini": () => PLACEHOLDER,
  })[name]?.() ?? { address: fakes[name].address, serial_number: farm.BAMBU[name].serial, access_code: farm.WHOLE_BAMBU.access_code };
const printers = {};
for (const p of farm.PRINTERS) {
  const made = await ok(owner.post("/api/printers", { ...p, nozzle_diameter: "0.4", ...link(p.name) }), p.name);
  printers[p.name] = made.id;
}
notes.printers = printers;
const stateOf = (name) => (all) => all?.find((s) => s.printer_id === printers[name])?.state;
const ready = (name) => until(owner, "/api/printers/status", (all) => ["IDLE", "FINISH", "CANCELLED"].includes(stateOf(name)(all)));
for (const name of Object.keys(fakes)) {
  const all = await ready(name);
  if (!stateOf(name)(all)) throw new Error(`${name} doesn't answer: ${JSON.stringify(all)}`);
}

// ---- the filament shelf --------------------------------------------------------------
const stock = (await ok(owner.get("/api/inventory"), "the inventory")).stocks[0].id;
await ok(
  owner.put("/api/inventory/counts", {
    stock_id: stock,
    counts: farm.SHELF.map(({ filament_id, color, unopened }) => ({ catalog: { filament_id, color }, unopened })),
  }),
  "the shelf",
);

// ---- sliced models -------------------------------------------------------------------
const labels = {};
for (const l of farm.LABELS) labels[l.name] = (await ok(owner.post("/api/labels", { ...l, scope: "site" }), l.name)).id;
const jobs = {};
// Oldest first, so the server's own order is the right one.
for (const [key, j] of Object.entries(farm.JOBS).sort((a, b) => b[1].ago - a[1].ago)) {
  const started = Date.now();
  const made = await ok(
    people[j.by].form("/api/jobs", {
      source: "server",
      routing: "auto",
      model: [new Blob([readFileSync(join(modelsDir, j.model))]), j.model],
      machine: j.machine,
      process: j.process,
      filament: j.filament,
      colours: JSON.stringify([j.colour]),
      bed_type: j.bed_type,
      overrides: JSON.stringify(j.overrides ?? {}),
      ...(j.plates ? { plates: JSON.stringify(j.plates) } : {}),
    }),
    key,
  );
  // The server says "done" a moment before it has the package.
  const done = await until(owner, `/api/jobs/${made.id}`, (x) => x.package_json || !["queued", "slicing", "done"].includes(x.status), 1200);
  if (done.status !== "done") throw new Error(`${key}: ${done.status}: ${done.error}`);
  const plate = JSON.parse(done.package_json).plates[0];
  if (plate.check?.verdict) throw new Error(`${key}: the G-code check has something to say: ${JSON.stringify(plate.check)}`);
  jobs[key] = { id: made.id, seconds: done.print_time_sec };
  notes.jobs[made.id] = { key, ago: j.ago };
  for (const l of j.labels ?? []) await ok(owner.put(`/api/labels/${labels[l]}/items`, { kind: "job", target_id: made.id, on: true }), `${key}: ${l}`);
  console.log(`${key}: ${Math.round(done.print_time_sec / 60)} min of printing, sliced in ${Math.round((Date.now() - started) / 1000)} s`);
}

// ---- the project: before the prints, so they count for it ----------------------------
const { by, ago, dueInDays, items, ...project } = farm.PROJECT;
const due = new Date(Date.now() + dueInDays * 86_400_000).toISOString().slice(0, 10);
const made = await ok(
  people[by].post("/api/projects", {
    ...project,
    due_at: due,
    items: items.map(({ job, quantity }) => ({ job_id: jobs[job].id, quantity })),
  }),
  "the project",
);
notes.projects[made.id] = { ago };

// ---- prints --------------------------------------------------------------------------
/** Only one container plays a whole Bambu printer, so each borrows it in turn. */
let borrowed = null;
async function lend(name) {
  if (borrowed === name) return;
  if (borrowed) await ok(owner.patch(`/api/printers/${printers[borrowed]}`, link(borrowed)), borrowed);
  borrowed = name;
  if (name) await ok(owner.patch(`/api/printers/${printers[name]}`, farm.WHOLE_BAMBU), name);
}
const isBambu = (name) => farm.PRINTERS.find((p) => p.name === name).protocol === "bambu";

async function send({ job, printer, by: who }) {
  if (isBambu(printer)) await lend(printer);
  await ready(printer);
  await until(owner, `/api/prints?printer=${printers[printer]}&active=1`, (l) => l.length === 0);
  const sent = await ok(people[who].post(`/api/jobs/${jobs[job].id}/print`, { printer_id: printers[printer], plate: 1 }), `${job} on ${printer}`);
  return sent.id;
}

for (const h of farm.HISTORY) {
  const id = await send(h);
  const ended = await until(owner, `/api/prints/${id}`, (p) => ["finished", "failed", "cancelled"].includes(p.status), 240);
  if (ended.status !== "finished") throw new Error(`${h.job} on ${h.printer}: ${ended.status}: ${ended.error}`);
  notes.prints[id] = { ago: h.ago, seconds: jobs[h.job].seconds, checked: Boolean(h.outcome) };
  if (h.outcome) {
    const { all, good, failed, reason, note } = h.outcome;
    const body = good === undefined && all === "good" ? { all, note } : { note, lines: ended.lines.map((l) => ({ line: l.line, good: good ?? 0, failed: failed ?? l.planned, reason })) };
    await ok(people[h.by].post(`/api/prints/${id}/outcome`, body), `how ${h.job} came out`);
    await ok(owner.post(`/api/printers/${printers[h.printer]}/bed-clear`), `${h.printer}: bed clear`);
  }
  console.log(`${h.job} on ${h.printer}: printed`);
}
await lend(null);

// ---- the queue -----------------------------------------------------------------------
for (const q of farm.QUEUE) {
  const r = await ok(
    people[q.by].post("/api/queue", { job_id: jobs[q.job].id, plate: 1, count: q.count, printer_id: q.printer ? printers[q.printer] : undefined }),
    `${q.job} in the queue`,
  );
  for (const e of Array.isArray(r) ? r : (r.entries ?? [r])) notes.queue[e.id] = { ago: q.ago };
}

notes.jobIds = Object.fromEntries(Object.entries(jobs).map(([key, j]) => [key, j.id]));
writeFileSync(notesFile, JSON.stringify(notes, null, 1));
await Promise.all(Object.values(fakes).map((f) => f.close()));
process.exit(0);
