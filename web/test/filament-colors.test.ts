// Which filament colours the preview takes for real (src/jobConfig.ts) and
// what it draws (src/components/preview/colors.ts).
import { expect, test } from "bun:test";
import { hexToRgb, realColors, toolColors } from "../src/components/preview/colors";
import type { ParsedGcode } from "../src/components/preview/types";
import { jobColors, printColors, type ColoredJob } from "../src/jobConfig";
import type { Plate } from "../src/printers";

const job = (over: Partial<ColoredJob>): ColoredJob => ({
  source: "server",
  config_json: null,
  overrides_json: null,
  inputs: { filaments: ["PLA", "Support"] },
  ...over,
});
const parsed = (filamentColors: string[], toolCount = filamentColors.length) => ({ info: { filamentColors, toolCount } }) as unknown as ParsedGcode;
const plate = { filaments: [{ id: 2, color: "#808080" }] } as unknown as Plate;

test("the slicer's placeholders aren't colours anyone chose", () => {
  // What crates/core/src/profiles.rs fills in for several filaments without colours.
  const config_json = JSON.stringify({ filament_colour: ["#808080", "#FFFFFF"], default_filament_colour: ["", ""] });
  expect(jobColors(job({ config_json }), plate)).toEqual([null, null]);
});

test("the job's own colours, then an override, then the profile's", () => {
  const config_json = JSON.stringify({ default_filament_colour: ["#008000", "#FF8000"] });
  expect(jobColors(job({ config_json }), plate)).toEqual(["#008000", "#ff8000"]);
  expect(jobColors(job({ config_json, overrides_json: JSON.stringify({ filament_colour: ["#111111"] }) }), plate)).toEqual(["#111111", "#ff8000"]);
  const inputs = { filaments: ["PLA", "Support"], colours: ["#808080", ""] };
  // A grey somebody picked stays grey.
  expect(jobColors(job({ config_json, inputs }), plate)).toEqual(["#808080", "#ff8000"]);
});

test("an uploaded file's colours are its own", () => {
  expect(jobColors(job({ source: "upload", inputs: null }), plate)).toEqual([null, "#808080"]);
  expect(jobColors(job({ source: "upload", inputs: null }), null)).toEqual([]);
});

test("a print shows the spools it was sent to", () => {
  expect(printColors('["#C12E1F",null]', [null, "#ffffff"])).toEqual(["#c12e1f", "#ffffff"]);
  expect(printColors(null, [null])).toEqual([null]);
});

test("unknown filaments are drawn in false colours, never grey", () => {
  const file = parsed(["#808080", "#ffffff"]);
  expect(toolColors(file)).toEqual(["#808080", "#ffffff"]);
  const drawn = toolColors(file, [null, "#ffffff"]);
  expect(drawn[0]).not.toBe("#808080");
  expect(drawn[1]).toBe("#ffffff");
  expect(realColors(file, [null, "#ffffff"])).toEqual([null, "#ffffff"]);
});

test("false colours differ and have a hue", () => {
  const colors = toolColors(parsed([], 8), undefined, true);
  expect(new Set(colors).size).toBe(8);
  for (const c of colors) {
    const rgb = hexToRgb(c);
    expect(Math.max(...rgb) - Math.min(...rgb)).toBeGreaterThan(60);
  }
  expect(toolColors(parsed(["#000000"]), ["#000000"], true)[0]).not.toBe("#000000");
});
