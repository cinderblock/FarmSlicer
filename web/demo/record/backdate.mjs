// Puts what seed.mjs made in the past, in the stopped server's own database,
// so its lists, totals and estimates agree with the dates.
//
//   node web/demo/record/backdate.mjs <farmslicer.db> <notes.json>
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [, , dbFile, notesFile] = process.argv;
const notes = JSON.parse(readFileSync(notesFile, "utf8"));
const db = new DatabaseSync(dbFile);
const now = Date.now();
const HOUR = 3_600_000;

/** Times are UTC text: "YYYY-MM-DD HH:MM:SS", or RFC 3339. Keep each one's style. */
const parse = (text) => Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
const write = (ms, like) => {
  const iso = new Date(ms).toISOString();
  return like.includes("T") ? iso : iso.slice(0, 19).replace("T", " ");
};

/** Move a row's times back together: `first` lands on `at`, the rest keep their distance. */
function move(table, where, id, first, at) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE ${where} = ?`).get(id);
  if (!row) throw new Error(`${table} has no ${id}`);
  const by = at - parse(row[first]);
  for (const [column, value] of Object.entries(row)) {
    // A project's due date is a day, already the right one.
    if (!column.endsWith("_at") || column === "due_at" || typeof value !== "string") continue;
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${where} = ?`).run(write(parse(value) + by, value), id);
  }
}

for (const [id, { ago }] of Object.entries(notes.jobs)) {
  move("jobs", "id", id, "created_at", now - ago * HOUR);
  const slices = db.prepare("SELECT id FROM slices WHERE job_id = ?").all(id);
  for (const s of slices) move("slices", "id", s.id, "created_at", now - ago * HOUR + 40_000);
}

for (const [id, { ago, seconds, checked }] of Object.entries(notes.prints)) {
  const started = now - ago * HOUR;
  const ended = started + seconds * 1000;
  const at = { created_at: started - 45_000, uploaded_at: started - 20_000, started_at: started, finished_at: ended, updated_at: ended, outcome_at: checked ? ended + 25 * 60_000 : null };
  const row = db.prepare("SELECT * FROM prints WHERE id = ?").get(id);
  for (const [column, ms] of Object.entries(at)) {
    if (typeof row[column] !== "string" || ms === null) continue;
    db.prepare(`UPDATE prints SET ${column} = ? WHERE id = ?`).run(write(ms, row[column]), id);
  }
}

for (const [id, { ago }] of Object.entries(notes.projects)) {
  move("projects", "id", id, "created_at", now - ago * HOUR);
  for (const item of db.prepare("SELECT id, job_id, done_at FROM project_items WHERE project_id = ?").all(id)) {
    move("project_items", "id", item.id, "created_at", now - ago * HOUR);
    // Done when its last print was looked at.
    const last = db.prepare("SELECT MAX(outcome_at) AS at FROM prints WHERE job_id = ?").get(item.job_id).at;
    if (item.done_at) db.prepare("UPDATE project_items SET done_at = ? WHERE id = ?").run(last, item.id);
  }
}
for (const [id, { ago }] of Object.entries(notes.queue)) move("queue_entries", "id", id, "created_at", now - ago * HOUR);

// The filament log: what a print used, when it ended; the rest, since the
// spools were put on the shelf.
const shelved = now - 12 * 24 * HOUR;
for (const row of db.prepare("SELECT id, at, print_id FROM spool_log").all()) {
  const print = notes.prints[row.print_id];
  const at = print ? now - print.ago * HOUR + print.seconds * 1000 : shelved;
  db.prepare("UPDATE spool_log SET at = ? WHERE id = ?").run(write(at, row.at), row.id);
}
for (const { id } of db.prepare("SELECT id FROM spools").all()) move("spools", "id", id, "created_at", shelved);

// People and labels have been there for a while; the visitor signed in a moment ago.
const longAgo = now - 40 * 24 * HOUR;
for (const table of ["users", "labels", "roles"]) {
  for (const { id } of db.prepare(`SELECT id FROM ${table}`).all()) move(table, "id", id, "created_at", longAgo);
}
db.close();
console.log("backdated");
