// The demo's farm: the recorded one, then whatever the visitor does to it.
// Rows are kept as the server's tables are; the answers' computed fields
// (fits, costs, counts) are worked out when asked.
import type { Capabilities, DispatchState, PrinterStatus } from "../../src/printers";
import type { Recording, Timeline } from "../recording";
import type { Core } from "./core";
import { fromSql, shiftTimes, sqlTime } from "./dates";
import { type Disk, Table } from "./disk";
import { beginsAt, cold, endsAt, type Heat, heatedTo, hot, phaseAt, type Run, statusAt, underWay, uploadedAt } from "./clock";

/** The visitor's demo starts over after this long (ms). */
const LASTS = 86_400_000;
/** How far along the prints under way are when the visitor comes. */
const UNDER_WAY = 0.35;

export interface Model {
  idx: number;
  name: string;
  bytes: number;
  sha256: string | null;
  stored: boolean;
}

/** A job as `GET /api/jobs` lists it, without what's computed. */
export interface JobRow {
  id: string;
  model_name: string;
  status: string;
  progress: number;
  progress_message: string | null;
  gcode_path: string | null;
  print_time_sec: number | null;
  filament_used_g: number | null;
  error: string | null;
  warnings: string | null;
  config_json: string | null;
  package_json: string | null;
  inputs_json: string | null;
  plate_json: string | null;
  source: string;
  created_at: string;
  updated_at: string;
  user_id: string | null;
  username: string | null;
  retargeted_from: string | null;
  stored_bytes: number;
  /** Everything else the server has. */
  [field: string]: unknown;
}

export interface Job {
  /** Larger = newer. */
  order: number;
  row: JobRow;
  models: Model[];
  /** By plate, as they're worked out. The recorded jobs' are in the recording. */
  timelines: Record<number, Timeline>;
}

export interface Line {
  line: number;
  item_id: string | null;
  model_idx: number | null;
  name: string;
  planned: number;
  good: number | null;
  failed: number | null;
  reason: string | null;
}

export interface PrintRow {
  id: string;
  job_id: string | null;
  plate: number;
  printer_id: string;
  printer_name: string;
  name: string;
  status: string;
  progress: number;
  created_at: string;
  uploaded_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  user_id: string | null;
  username: string | null;
  outcome: string | null;
  outcome_by: string | null;
  outcome_at: string | null;
  outcome_note: string | null;
  lines: Line[];
  [field: string]: unknown;
}

export interface Print {
  order: number;
  row: PrintRow;
}

export interface QueueRow {
  id: string;
  job_id: string;
  plate: number;
  status: string;
  priority: number;
  held: boolean;
  printer_id: string | null;
  pool_id: string | null;
  print_id: string | null;
  note: string | null;
  created_at: string;
  created_by: string | null;
  created_by_name: string | null;
  sent_at: string | null;
  updated_at: string;
  [field: string]: unknown;
}

export interface QueueEntry {
  order: number;
  row: QueueRow;
}

export interface PrinterRow {
  id: string;
  name: string;
  protocol: string;
  capabilities: Capabilities;
  nozzle_diameter: string;
  plate_type: string;
  [field: string]: unknown;
}

/** A printer, what's on it, and how warm it is. */
export interface OnFarm {
  row: PrinterRow;
  dispatch: Omit<DispatchState, "waiting_for">;
  /** Its status with nothing on it. */
  idle: PrinterStatus;
  run: Run | null;
  heat: Heat;
}

export interface LabelRow {
  id: string;
  name: string;
  color: string;
  scope: string;
  [field: string]: unknown;
}

export interface Labels {
  labels: LabelRow[];
  links: Record<string, Record<string, string[]>>;
  [field: string]: unknown;
}

export interface SliceRow {
  id: string;
  job_id: string;
  created_at: string;
  [field: string]: unknown;
}

interface Meta {
  /** Which recording, and when the visitor came. */
  recording: string;
  since: number;
}

export const ACTIVE = ["uploading", "starting", "printing", "paused"];

export interface Me {
  id: string;
  username: string;
}

export class Farm {
  readonly jobs: Table<Job>;
  readonly prints: Table<Print>;
  readonly queue: Table<QueueEntry>;
  readonly printers: Table<OnFarm>;
  readonly slices: Table<SliceRow>;
  readonly labels: Table<Labels>;
  private readonly tables: Record<string, Table<never>>;
  private meta: Meta = { recording: "", since: 0 };
  /** The recorded answers, dated from when the visitor came. */
  private answers: Recording["answers"] = {};
  private last = 0;
  private readonly recording: Recording;
  readonly disk: Disk;
  /** What the server does in Rust. */
  readonly core: Core;

  private constructor(recording: Recording, disk: Disk, core: Core) {
    this.recording = recording;
    this.disk = disk;
    this.core = core;
    this.jobs = new Table("jobs", disk);
    this.prints = new Table("prints", disk);
    this.queue = new Table("queue", disk);
    this.printers = new Table("printers", disk);
    this.slices = new Table("slices", disk);
    this.labels = new Table("labels", disk);
    this.tables = {
      jobs: this.jobs,
      prints: this.prints,
      queue: this.queue,
      printers: this.printers,
      slices: this.slices,
      labels: this.labels,
    } as unknown as Record<string, Table<never>>;
  }

  static async open(recording: Recording, disk: Disk, core: Core, now: number): Promise<Farm> {
    const farm = new Farm(recording, disk, core);
    const rows = await disk.rows();
    const meta = rows.find(([table]) => table === "meta")?.[2] as Meta | undefined;
    if (meta?.recording !== recording.recorded_at || now - meta.since > LASTS) {
      await farm.reset(now);
      return farm;
    }
    farm.meta = meta;
    farm.date();
    for (const [table, id, value] of rows) farm.tables[table]?.load(id, value as never);
    farm.last = Math.max(0, ...[farm.jobs, farm.prints, farm.queue].flatMap((t) => t.all().map((r) => r.order)));
    return farm;
  }

  /** The demo is older than it lasts. */
  stale(now: number): boolean {
    return now - this.meta.since > LASTS;
  }

  get since(): number {
    return this.meta.since;
  }

  /** The recorded answer to `path`, dated from when the visitor came. */
  recorded<T>(path: string): T | undefined {
    return this.answers[path]?.body as T | undefined;
  }

  /** A recorded answer that must be there. */
  private was<T>(path: string): T {
    const body = this.recorded<T>(path);
    if (body === undefined) throw new Error(`the recording has no ${path}`);
    return body;
  }

  recordedFile(path: string) {
    return this.recording.files[path];
  }

  get me(): Me {
    return this.was<Me>("/api/me");
  }

  /** Larger than every one before. */
  next(): number {
    return ++this.last;
  }

  private date() {
    this.answers = JSON.parse(
      shiftTimes(JSON.stringify(this.recording.answers), this.meta.since - Date.parse(this.recording.recorded_at)),
    ) as Recording["answers"];
  }

  /** Back to how it was recorded, as if that were now. */
  async reset(now: number): Promise<void> {
    await this.disk.clear();
    for (const t of Object.values(this.tables)) t.clear();
    this.meta = { recording: this.recording.recorded_at, since: now };
    this.disk.put("meta", "meta", this.meta);
    this.date();

    const jobs = this.was<JobRow[]>("/api/jobs");
    for (const row of [...jobs].reverse()) {
      const { models } = this.was<{ models: Model[] }>(`/api/jobs/${row.id}`);
      this.jobs.put(row.id, { order: this.next(), row, models, timelines: { 1: this.recording.timelines[row.id] } });
    }
    for (const { id } of [...this.was<PrintRow[]>("/api/prints?limit=200")].reverse()) {
      // The list's rows have a cost as well, worked out as they're read.
      this.prints.put(id, { order: this.next(), row: this.was<PrintRow>(`/api/prints/${id}`) });
    }
    for (const row of this.was<{ entries: QueueRow[] }>("/api/queue").entries) {
      this.queue.put(row.id, { order: this.next(), row });
    }
    for (const row of this.was<SliceRow[]>("/api/slices")) this.slices.put(row.id, row);
    this.labels.put("labels", this.was<Labels>("/api/labels"));
    this.seedPrinters(now);
  }

  private seedPrinters(now: number) {
    const statuses = this.was<PrinterStatus[]>("/api/printers/status");
    for (const row of this.was<(PrinterRow & { dispatch: DispatchState })[]>("/api/printers")) {
      const status = statuses.find((s) => s.printer_id === row.id);
      if (!status) throw new Error(`${row.name} has no status`);
      const { waiting_for: _, ...dispatch } = row.dispatch;
      // Its camera's pictures are drawn in the page (cameras.ts). Nothing
      // records them, and a printer that's off has none.
      row.capabilities = { ...row.capabilities, camera: row.capabilities.camera && status.online, recordings: false };
      this.printers.put(row.id, { row, dispatch, idle: withNothingOn(status), run: null, heat: cold(now) });
    }
    for (const { print, printer } of this.recording.running) {
      const run = underWay(now, this.sending(print), UNDER_WAY);
      this.printers.set(printer, { run, heat: hot(now, run.nozzle, run.bed) });
      const began = sqlTime(beginsAt(run));
      this.setPrint(print, { created_at: sqlTime(run.sent), uploaded_at: sqlTime(uploadedAt(run)), started_at: began, updated_at: began });
    }
    // The one that has finished, with nobody having said how it came out:
    // its bed is still to be cleared, and the queue waits for that.
    const last = this.printList().find((p) => p.status === "finished" && !p.outcome);
    if (last?.finished_at && last.started_at) {
      const ended = fromSql(last.finished_at);
      const run = { ...underWay(ended, this.sending(last.id), 1), paused: false };
      const { dispatch } = this.printer(last.printer_id);
      this.printers.set(last.printer_id, {
        run,
        dispatch: { ...dispatch, send_mode: "confirm", set_by: last.username, set_at: last.started_at, bed_clear_at: last.started_at },
      });
    }
  }

  /** What a recorded print's printer needs to know. */
  private sending(print: string) {
    const { row } = this.printOf(print);
    const job = this.job(row.job_id ?? "");
    const plate = platesOf(job.row)[0];
    return {
      print,
      file: String(row.file_name),
      total: plate.print_time_sec ?? job.row.print_time_sec ?? 0,
      material: plate.filaments[0]?.material ?? "",
      timeline: job.timelines[1],
    };
  }

  // ---- rows ------------------------------------------------------------------------

  job(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`there is no job ${id}`);
    return job;
  }

  setJob(id: string, change: Partial<JobRow>): JobRow {
    return this.jobs.set(id, { row: { ...this.job(id).row, ...change } as JobRow }).row;
  }

  /** Newest first. */
  jobList(): Job[] {
    return this.jobs.all().sort((a, b) => b.order - a.order);
  }

  private printOf(id: string): Print {
    const print = this.prints.get(id);
    if (!print) throw new Error(`there is no print ${id}`);
    return print;
  }

  setPrint(id: string, change: Partial<PrintRow>): PrintRow {
    return this.prints.set(id, { row: { ...this.printOf(id).row, ...change } as PrintRow }).row;
  }

  /** Newest first. */
  printList(): PrintRow[] {
    return this.prints
      .all()
      .sort((a, b) => b.order - a.order)
      .map((p) => p.row);
  }

  setEntry(id: string, change: Partial<QueueRow>): QueueRow {
    const entry = this.queue.get(id);
    if (!entry) throw new Error(`there is no queue entry ${id}`);
    return this.queue.set(id, { row: { ...entry.row, ...change } as QueueRow }).row;
  }

  /** In the order they print. */
  queueList(statuses: string[] = ["queued"]): QueueRow[] {
    return this.queue
      .all()
      .filter((e) => statuses.includes(e.row.status))
      .sort((a, b) => b.row.priority - a.row.priority || a.order - b.order)
      .map((e) => e.row);
  }

  printer(id: string): OnFarm {
    const printer = this.printers.get(id);
    if (!printer) throw new Error(`there is no printer ${id}`);
    return printer;
  }

  /** As the Printers page has them. */
  printerList(): OnFarm[] {
    return this.printers.all().sort((a, b) => a.row.name.localeCompare(b.row.name));
  }

  status(printer: OnFarm, now: number): PrinterStatus {
    return statusAt(printer.idle, printer.row.protocol, printer.run, printer.heat, now);
  }

  // ---- time ------------------------------------------------------------------------

  /** Bring the prints' records up to `now`. True when one of them ended. */
  settle(now: number): boolean {
    let ended = false;
    for (const { row, run } of this.printers.all()) {
      const print = run && this.prints.get(run.print)?.row;
      if (!run || !print || !ACTIVE.includes(print.status)) continue;
      const phase = phaseAt(run, now);
      if (phase === print.status) continue;
      const change: Partial<PrintRow> = { status: phase, updated_at: sqlTime(now) };
      const began = phase === "cancelled" ? run.at > beginsAt(run) : now >= beginsAt(run);
      if (phase !== "uploading") change.uploaded_at = sqlTime(uploadedAt(run));
      if (began) change.started_at = sqlTime(beginsAt(run));
      if (print.status === "uploading") this.warm(row.id, run, uploadedAt(run));
      if (phase === "finished" || phase === "cancelled") {
        const at = phase === "finished" ? endsAt(run) : run.at;
        change.finished_at = sqlTime(at);
        change.progress = this.progress(print, now);
        this.printers.set(row.id, { heat: heatedTo(this.printer(row.id).heat, at, 0, 0) });
        ended = true;
      }
      this.setPrint(print.id, change);
      if (phase === "finished" || phase === "cancelled") this.printEnded(print.id, now);
    }
    return ended;
  }

  private warm(printer: string, run: Run, at: number) {
    this.printers.set(printer, { heat: heatedTo(this.printer(printer).heat, at, run.nozzle, run.bed) });
  }

  /** What follows a print's end (src/queue.rs `print_ended`). */
  private printEnded(id: string, now: number) {
    const print = this.printOf(id).row;
    const at = sqlTime(now);
    const entry = this.queueList(["sent"]).find((e) => e.print_id === id);
    if (print.status === "finished") {
      if (entry) this.setEntry(entry.id, { status: "printed", updated_at: at });
      return;
    }
    // Nothing printed: the plate waits for a printer again.
    if (!print.started_at) {
      if (entry) this.setEntry(entry.id, { status: "queued", print_id: null, sent_at: null, updated_at: at });
      return;
    }
    if (entry) this.setEntry(entry.id, { status: "failed", updated_at: at });
    this.setPrint(id, {
      outcome: "failed",
      outcome_by: "printer",
      outcome_at: at,
      lines: print.lines.map((l) => ({ ...l, good: 0, failed: l.planned, reason: "cancelled" })),
    });
  }

  /** The print's percentage: of the upload, then of the print. */
  progress(print: PrintRow, now: number): number {
    const run = this.printers.get(print.printer_id)?.run;
    if (!run || run.print !== print.id || !ACTIVE.includes(print.status)) return print.progress;
    if (now < uploadedAt(run)) return Math.floor(((now - run.sent) / (uploadedAt(run) - run.sent)) * 100);
    return this.status(this.printer(print.printer_id), now).percent ?? 0;
  }
}

/** A printer's status with nothing on it. */
function withNothingOn(status: PrinterStatus): PrinterStatus {
  if (!status.online) return status;
  return {
    ...status,
    state: "IDLE",
    vendor_state: status.vendor_state && /^[A-Z]/.test(status.vendor_state) ? "IDLE" : "standby",
    percent: null,
    remaining_minutes: null,
    layer: null,
    total_layers: null,
    file_position: null,
    job_name: null,
    job_key: null,
    job_file: null,
    active_slot: null,
  };
}

// ---- what a job's package holds ----------------------------------------------------

export interface PlateFilament {
  id: number;
  material: string;
  color: string;
  used_g: number;
}

export interface Plate {
  index: number;
  print_time_sec: number | null;
  weight_g: number | null;
  filaments: PlateFilament[];
  has_thumbnail: boolean;
  objects: string[];
  check?: { findings: { severity: string; message: string }[]; filament_g?: Record<string, number> } | null;
}

export interface Package {
  format: "bambu3mf" | "gcode";
  plates: Plate[];
}

export const packageOf = (row: JobRow): Package | null => (row.package_json ? (JSON.parse(row.package_json) as Package) : null);
export const platesOf = (row: JobRow): Plate[] => packageOf(row)?.plates ?? [];
