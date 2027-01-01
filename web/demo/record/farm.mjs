// What the demo farm is: its profiles, printers, people, sliced models and
// history. All of it made up. seed.mjs makes it on a real server, and
// capture.mjs saves what that server then answers.
import { startFakeBambuMqtt } from "../../../tests/fake-bambu-mqtt.mjs";
import { startFakeMoonraker } from "../../../tests/fake-moonraker/fake-moonraker.mjs";
import { startFakePrusaLink } from "../../../tests/fake-prusalink/fake-prusalink.mjs";

const X1C = "Bambu Lab X1 Carbon 0.4 nozzle";
const A1M = "Bambu Lab A1 mini 0.4 nozzle";
const VORON = "Voron 2.4 350 0.4 nozzle";
const MK4S = "Prusa MK4S 0.4 nozzle";

export const MACHINES = [X1C, A1M, VORON, MK4S];
/** Filament presets, by the part of the name before "@". */
export const FILAMENTS = [
  "Bambu PLA Basic",
  "Bambu PLA Matte",
  "Bambu PLA Silk+",
  "Bambu PETG HF",
  "Bambu ABS",
  "Generic PLA",
  "Generic PETG",
  "Generic ABS",
  "Generic TPU",
  "Prusa Generic PLA",
  "Prusa Generic PETG",
];

/** The visitor. Everyone else is colleagues of theirs. */
export const VISITOR = "demo";
export const PEOPLE = ["robin", "kai"];
/** What the visitor may do: run the printers, not manage the site. */
export const VISITOR_ROLE = {
  name: "Operator",
  scope: "site",
  description: "Runs the printers.",
  caps: ["printers.operate", "library.view_all", "labels.manage", "inventory.manage"],
};

/** A spool in a tray; `tag` stands for its RFID tag. */
const spool = (tag, type, color, name, filament, remain) => ({
  tray_type: type,
  tray_color: `${color}FF`,
  tray_sub_brands: name,
  tray_info_idx: filament,
  tray_uuid: `D3E0${String(tag).padStart(28, "0")}`,
  tray_weight: "1000",
  remain,
});
const ams = (...spools) => ({
  tray_now: "255",
  ams: [{ id: "0", humidity: "4", tray: spools.map((s, i) => ({ id: String(i), ...s })) }],
});
const idle = { gcode_state: "IDLE", mc_percent: 0, print_error: 0, nozzle_temper: 25, nozzle_target_temper: 0, bed_temper: 24, bed_target_temper: 0, chamber_temper: 26, spd_lvl: 2, wifi_signal: "-48dBm", nozzle_diameter: "0.4", hms: [] };

/** What the two Bambu printers with a fake status link say. */
export const BAMBU = {
  "X1C Left": {
    serial: "DEMO0000000001",
    report: {
      ...idle,
      ams: ams(
        spool(1, "PLA", "C96F4A", "PLA Matte", "GFA01", 62),
        spool(2, "PLA", "F5F5F0", "PLA Basic", "GFA00", 88),
        spool(3, "PETG", "1F2A37", "PETG HF", "GFG02", 41),
        {}, // empty
      ),
    },
  },
  "X1C Right": {
    serial: "DEMO0000000002",
    report: {
      ...idle,
      ams: ams(
        spool(4, "PLA", "F59E0B", "PLA Basic", "GFA00", 74),
        spool(5, "PLA", "0E7490", "PLA Basic", "GFA00", 35),
        spool(6, "PETG", "E5E7EB", "PETG HF", "GFG02", 93),
        spool(7, "PLA", "7C3AED", "PLA Silk+", "GFA06", 57),
      ),
    },
  },
};

/** In the order they were added. `area` groups them on the Printers page. */
export const PRINTERS = [
  { name: "X1C Left", machine_profile: "Bambu Lab X1 Carbon", protocol: "bambu", area: "Bench", plate_type: "Textured PEI Plate" },
  { name: "X1C Right", machine_profile: "Bambu Lab X1 Carbon", protocol: "bambu", area: "Bench", plate_type: "Textured PEI Plate" },
  { name: "Voron", machine_profile: "Voron 2.4 350", protocol: "moonraker", area: "Rack", plate_type: "Textured PEI Plate" },
  { name: "MK4S", machine_profile: "Prusa MK4S", protocol: "prusalink", area: "Rack", plate_type: "Textured PEI Plate" },
  { name: "A1 mini", machine_profile: "Bambu Lab A1 mini", protocol: "bambu", area: "Rack", plate_type: "Textured PEI Plate" },
];

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** `cols` × `rows` copies of the job's one model, `dx` and `dy` apart. */
const grid = (cols, rows, dx, dy) => ({
  plates: [
    {
      objects: Array.from({ length: cols * rows }, (_, i) => ({
        model: 0,
        placement: {
          rotation: IDENTITY,
          offset: [((i % cols) - (cols - 1) / 2) * dx, (Math.floor(i / cols) - (rows - 1) / 2) * dy],
        },
      })),
    },
  ],
});

const PEI = "Textured PEI Plate";
const x1c = (process, filament, colour) => ({
  machine: X1C,
  process: `${process} @BBL X1C`,
  filament: `${filament} @BBL X1C`,
  colour,
  bed_type: PEI,
});

/** Sliced models. `ago`: hours before the recording. */
export const JOBS = {
  benchyStandard: { model: "3DBenchy.3mf", by: VISITOR, ago: 52, ...x1c("0.20mm Standard", "Bambu PLA Basic", "#F59E0B"), labels: ["Calibration"] },
  benchyStrength: { model: "3DBenchy.3mf", by: VISITOR, ago: 51.4, ...x1c("0.20mm Strength", "Bambu PLA Basic", "#F59E0B"), labels: ["Calibration"] },
  benchyFine: { model: "3DBenchy.3mf", by: VISITOR, ago: 50.8, ...x1c("0.12mm Fine", "Bambu PLA Basic", "#F59E0B"), labels: ["Calibration"] },
  benchyVoron: {
    model: "3DBenchy.3mf",
    by: "kai",
    ago: 3.2,
    machine: VORON,
    process: "0.20mm Standard @Voron",
    filament: "Generic ABS @System",
    colour: "#DC2626",
    bed_type: PEI,
    labels: ["Calibration"],
  },
  planter: { model: "Twisted planter.stl", by: VISITOR, ago: 20, ...x1c("0.20mm Standard", "Bambu PLA Matte", "#C96F4A") },
  planterDraft: { model: "Twisted planter.stl", by: VISITOR, ago: 21, ...x1c("0.28mm Extra Draft", "Bambu PLA Matte", "#C96F4A") },
  gear: { model: "Spur gear 24T.stl", by: "robin", ago: 98, ...x1c("0.20mm Standard", "Bambu PETG HF", "#1F2A37"), plates: grid(2, 2, 58, 58) },
  gearStrong: {
    model: "Spur gear 24T.stl",
    by: "robin",
    ago: 74,
    ...x1c("0.20mm Strength", "Bambu PETG HF", "#1F2A37"),
    overrides: { sparse_infill_density: "40%", wall_loops: "6" },
    plates: grid(2, 2, 58, 58),
    labels: ["Tested"],
  },
  bracketSpeed: {
    model: "Shelf bracket.stl",
    by: "robin",
    ago: 122,
    machine: MK4S,
    process: "0.20mm SPEED @MK4S 0.4",
    filament: "Prusa Generic PETG @MK4S",
    colour: "#475569",
    bed_type: PEI,
    plates: grid(2, 2, 80, 70),
  },
  bracketStrong: {
    model: "Shelf bracket.stl",
    by: "robin",
    ago: 97,
    machine: MK4S,
    process: "0.20mm STRUCTURAL @MK4S 0.4",
    filament: "Prusa Generic PETG @MK4S",
    colour: "#475569",
    bed_type: PEI,
    plates: grid(2, 2, 80, 70),
    labels: ["Tested"],
  },
  clips: {
    model: "Cable clip.stl",
    by: "kai",
    ago: 146,
    machine: A1M,
    process: "0.20mm Standard @BBL A1M",
    filament: "Bambu PLA Basic @BBL A1M",
    colour: "#0E7490",
    bed_type: PEI,
    plates: grid(3, 4, 40, 22),
  },
};

export const LABELS = [
  { name: "Calibration", color: "blue" },
  { name: "Tested", color: "green" },
];

/** Finished prints, oldest first. `ago`: hours before the recording, when each started. */
export const HISTORY = [
  { job: "clips", printer: "A1 mini", by: "kai", ago: 145, outcome: { all: "good" } },
  { job: "clips", printer: "A1 mini", by: "kai", ago: 121.5, outcome: { good: 10, failed: 2, reason: "adhesion", note: "Two came off the front edge." } },
  { job: "bracketSpeed", printer: "MK4S", by: "robin", ago: 119, outcome: { all: "good", note: "Flexes under load: more walls next time." } },
  { job: "gear", printer: "X1C Right", by: "robin", ago: 97, outcome: { all: "good" } },
  { job: "bracketStrong", printer: "MK4S", by: "robin", ago: 95.5, outcome: { all: "good" } },
  { job: "gearStrong", printer: "X1C Right", by: "robin", ago: 73, outcome: { all: "good" } },
  { job: "benchyStandard", printer: "X1C Right", by: VISITOR, ago: 50.5, outcome: { all: "good" } },
  { job: "benchyStrength", printer: "X1C Right", by: VISITOR, ago: 48.7, outcome: { all: "good" } },
  { job: "benchyFine", printer: "X1C Left", by: VISITOR, ago: 48.2, outcome: { all: "failed", reason: "spaghetti", note: "Knocked loose at the chimney." } },
  { job: "benchyFine", printer: "X1C Left", by: VISITOR, ago: 45.6, outcome: { all: "good" } },
  { job: "planterDraft", printer: "X1C Right", by: VISITOR, ago: 19.8, outcome: { all: "good" } },
  { job: "bracketStrong", printer: "MK4S", by: "robin", ago: 26, outcome: { all: "good" } },
  // Finished a while ago; nobody has said how it came out.
  { job: "bracketStrong", printer: "MK4S", by: "robin", ago: 5.5 },
];

/** Printing at the recording; the browser decides how far along they are. */
export const RUNNING = [
  { job: "planter", printer: "X1C Left", by: VISITOR },
  { job: "benchyVoron", printer: "Voron", by: "kai" },
];

export const PROJECT = {
  name: "Workshop shelves",
  by: VISITOR,
  ago: 123,
  dueInDays: 6,
  client_ref: "Workshop",
  items: [
    { job: "bracketStrong", quantity: 16 },
    { job: "clips", quantity: 24 },
    { job: "gearStrong", quantity: 4 },
  ],
};

/** Waiting for a printer. `ago`: hours before the recording. */
export const QUEUE = [
  { job: "bracketStrong", by: "robin", ago: 5, count: 1, printer: "MK4S" },
  { job: "clips", by: "kai", ago: 4.5, count: 1, printer: "A1 mini" },
  { job: "gearStrong", by: "robin", ago: 2, count: 2 },
];

/** Unopened spools on the shelf, by preset id and colour. */
export const SHELF = [
  { filament_id: "GFA00", color: "#FFFFFF", unopened: 3 },
  { filament_id: "GFA00", color: "#000000", unopened: 2 },
  { filament_id: "GFG02", color: "#000000", unopened: 4 },
];

export const PRUSA_PASSWORD = "demo-only";
const PORTS = { "X1C Left": 18831, "X1C Right": 18832, Voron: 17125, MK4S: 18080 };
/** Where nothing ever answers: the printer that's switched off. */
export const NOWHERE = "127.0.0.1:9";
/** tests/fake-printer, in this network namespace: takes files, prints in seconds. */
export const WHOLE_BAMBU = { address: "127.0.0.1", serial_number: "FAKE00000000001", access_code: "12345678" };

/**
 * The fake printers, on the same addresses each time. `printSeconds`: how
 * long a print takes on the Voron and the MK4S.
 */
export async function startPrinters({ printSeconds }) {
  const fakes = {
    Voron: await startFakeMoonraker({ port: PORTS.Voron, printSeconds, nozzle: 0.4 }),
    MK4S: await startFakePrusaLink({ port: PORTS.MK4S, password: PRUSA_PASSWORD, printSeconds }),
  };
  for (const [name, { serial, report }] of Object.entries(BAMBU)) {
    fakes[name] = await startFakeBambuMqtt(serial, report, PORTS[name]);
  }
  return fakes;
}
