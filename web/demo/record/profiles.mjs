// The few profiles the demo needs, copied out of OrcaSlicer's 80 MB: the
// demo's machines with their processes, some filaments, and what those
// inherit from. The recording server runs on this copy (ORCA_RESOURCES_DIR)
// and the browser gets the same one, so both know the same presets.
//
//   node web/demo/record/profiles.mjs <resources> <new resources>
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { FILAMENTS, MACHINES } from "./farm.mjs";

const NOZZLE = "0.4";
const LIBRARY = "OrcaFilamentLibrary";

const [from, to] = process.argv.slice(2);
if (!to) throw new Error("usage: profiles.mjs <resources> <new resources>");

const profiles = join(from, "profiles");
const presets = []; // { vendor, kind, path, json }
const byName = new Map(); // name → presets, in the order the server finds them
for (const vendor of readdirSync(profiles, { withFileTypes: true }).filter((d) => d.isDirectory())) {
  for (const kind of ["machine", "process", "filament"]) {
    let files = [];
    try {
      files = readdirSync(join(profiles, vendor.name, kind), { recursive: true, withFileTypes: true });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".json")) continue;
      const path = join(f.parentPath, f.name);
      const preset = { vendor: vendor.name, kind, path, json: JSON.parse(readFileSync(path, "utf8")) };
      presets.push(preset);
      byName.set(preset.json.name, [...(byName.get(preset.json.name) ?? []), preset]);
    }
  }
}

/** A preset and everything it inherits from, looked up as src/profiles.rs does. */
function chain(preset) {
  const out = [preset];
  for (let p = preset; p.json.inherits; ) {
    const candidates = byName.get(p.json.inherits);
    if (!candidates) throw new Error(`${p.json.name} inherits ${p.json.inherits}, which isn't there`);
    p = candidates.find((c) => c.vendor === preset.vendor) ?? candidates[0];
    out.push(p);
  }
  return out;
}

const keep = new Set();
const vendors = new Set();
const machines = MACHINES.map((name) => {
  const machine = presets.find((p) => p.kind === "machine" && p.json.name === name);
  if (!machine) throw new Error(`no machine preset is called "${name}"`);
  vendors.add(machine.vendor);
  return machine;
});
for (const m of machines) {
  chain(m).forEach((p) => keep.add(p));
  const model = presets.find((p) => p.json.type === "machine_model" && p.json.name === m.json.printer_model);
  if (!model) throw new Error(`"${m.json.name}" has no model`);
  // Only this nozzle's machine comes along, so only this nozzle is offered.
  model.json = { ...model.json, nozzle_diameter: NOZZLE };
  keep.add(model);
}

const alias = (name) => name.split("@")[0].trim();
const usable = (p) => {
  if (p.json.instantiation !== "true") return false;
  const list = p.json.compatible_printers;
  if (list?.length) return list.some((name) => MACHINES.includes(name));
  return p.kind === "filament" ? p.vendor === LIBRARY || vendors.has(p.vendor) : vendors.has(p.vendor);
};
for (const p of presets) {
  if (p.kind === "machine" || !usable(p)) continue;
  if (p.kind === "filament" && !FILAMENTS.includes(alias(p.json.name))) continue;
  chain(p).forEach((x) => keep.add(x));
}
for (const name of FILAMENTS) {
  if (![...keep].some((p) => p.kind === "filament" && alias(p.json.name) === name)) throw new Error(`no filament is called "${name}"`);
}

rmSync(to, { recursive: true, force: true });
for (const p of keep) {
  const dest = join(to, relative(from, p.path));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, JSON.stringify(p.json, null, 1));
}
// Bambu's colour names, and what isn't a profile at all.
for (const path of ["profiles/BBL/filament/filaments_color_codes.json", "info", "flush"]) {
  cpSync(join(from, path), join(to, path), { recursive: true });
}
console.log(`${keep.size} of ${presets.length} profiles`);
