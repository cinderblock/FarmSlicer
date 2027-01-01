// The recording's last step, on what capture.mjs saved:
//
//   bun demo/record/finish.ts <folder>
//
// - The fake printers' addresses become documentation addresses, and the
//   printer nobody answers for says so in plain words.
// - Each job's layers, with when they start and where in the file, for the
//   printers the browser simulates (web/demo/worker/clock.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Recording } from "../recording.ts";
import { timelineOf } from "../timeline.ts";

const folder = process.argv[2];
if (!folder) throw new Error("which folder?");
const file = join(folder, "recording.json");
const recording = JSON.parse(readFileSync(file, "utf8")) as Recording;

// ---- addresses ---------------------------------------------------------------------
const printers = recording.answers["/api/printers"].body as { id: string; address: string }[];
printers.forEach((p, i) => {
  p.address = `192.0.2.${11 + i}`;
});
const raw = new Map<string, string>();
for (const s of recording.answers["/api/printers/status"].body as { printer_id: string; connection_error: string | null }[]) {
  const at = printers.find((p) => p.id === s.printer_id)?.address;
  if (s.connection_error) raw.set(s.connection_error, `no answer at ${at}: is it switched on?`);
}
/** `v` with the raw connection errors in any of its strings said plainly. */
function plain(v: unknown): unknown {
  if (typeof v === "string") {
    let s = v;
    for (const [from, to] of raw) s = s.replaceAll(from, to);
    return s;
  }
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
recording.answers = plain(recording.answers) as Recording["answers"];

// ---- colours -----------------------------------------------------------------------
// The printer that took the files has its own spools: each print's colours
// are its job's.
interface Colours {
  job_id: string;
  filament_colors: string | null;
}
const coloursOf = (job: string) => (recording.answers[`/api/jobs/${job}`].body as { inputs: { colours: string[] } }).inputs.colours;
for (const [path, { body }] of Object.entries(recording.answers)) {
  if (!path.startsWith("/api/prints")) continue;
  for (const print of Array.isArray(body) ? (body as Colours[]) : [body as Colours]) {
    if (print.filament_colors) print.filament_colors = JSON.stringify(coloursOf(print.job_id));
  }
}

// ---- layers ------------------------------------------------------------------------
recording.timelines = {};
for (const [path, saved] of Object.entries(recording.files)) {
  const job = /^\/api\/jobs\/([^/]+)\/gcode$/.exec(path)?.[1];
  if (!job) continue;
  const bytes = readFileSync(join(folder, "files", saved.file));
  const timeline = timelineOf(saved.gzip ? gunzipSync(bytes) : bytes);
  if (timeline.start.length < 2) throw new Error(`${path} has no layers`);
  recording.timelines[job] = timeline;
}

const text = JSON.stringify(recording);
const left = /.{40}(?:127\.0\.0\.1|localhost:\d).{40}/.exec(text);
if (left) throw new Error(`an address of the recording's own network is left: ${left[0]}`);
writeFileSync(file, text);
console.log(`${Object.keys(recording.timelines).length} jobs' layers, ${Math.round(text.length / 1024)} KB`);
