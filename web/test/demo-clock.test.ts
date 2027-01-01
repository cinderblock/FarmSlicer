// The demo's simulated printers and its dates (web/demo/worker).
import { describe, expect, test } from "bun:test";
import { changed, doneAt, endsAt, heatAt, heatedTo, hot, phaseAt, placeAt, sendAt, statusAt, underWay } from "../demo/worker/clock";
import { fromSql, shiftTimes, sqlTime } from "../demo/worker/dates";
import type { PrinterStatus } from "../src/printers";

const T = Date.UTC(2026, 9, 20, 11);
const sending = {
  print: "p1",
  file: "Clip-1234abcd.gcode.3mf",
  total: 7500,
  material: "PETG HF",
  // Our own clock says 1000 s; the slicer, 7500.
  timeline: { start: [100, 300, 700], offset: [1000, 5000, 9000], seconds: 1000, bytes: 11_000 },
};

describe("dates", () => {
  test("round trip", () => {
    expect(sqlTime(T)).toBe("2026-10-20 11:00:00");
    expect(fromSql(sqlTime(T))).toBe(T);
  });

  test("every kind of time moves, and nothing else", () => {
    const json = JSON.stringify({
      a: "2026-10-20 11:00:00",
      b: "2026-10-20T11:00:00.123456+00:00",
      c: "2026-10-20T23:30:00Z",
      day: "2026-10-26",
      text: "made 2026-10-20 11:00:00",
      n: 20261020,
    });
    expect(JSON.parse(shiftTimes(json, 86_400_000 + 3_600_000))).toEqual({
      a: "2026-10-21 12:00:00",
      b: "2026-10-21T12:00:00.123456+00:00",
      c: "2026-10-22T00:30:00Z",
      day: "2026-10-27",
      text: "made 2026-10-20 11:00:00",
      n: 20261020,
    });
  });
});

describe("a print the visitor sends", () => {
  const run = sendAt(T, sending);

  test("goes through its phases and is over in about a minute", () => {
    expect(phaseAt(run, T + 1000)).toBe("uploading");
    expect(phaseAt(run, T + 5000)).toBe("starting");
    expect(phaseAt(run, T + 30_000)).toBe("printing");
    expect(phaseAt(run, T + 90_000)).toBe("finished");
    expect((endsAt(run) - T) / 1000).toBeCloseTo(83, 0);
  });

  test("pausing holds it, and it goes on from there", () => {
    const paused = changed(run, T + 30_000, { paused: true });
    const done = doneAt(run, T + 30_000);
    expect(phaseAt(paused, T + 600_000)).toBe("paused");
    expect(doneAt(paused, T + 600_000)).toBe(done);
    const resumed = changed(paused, T + 600_000, { paused: false });
    expect(doneAt(resumed, T + 601_000)).toBeCloseTo(done + 100, 5);
  });

  test("speed changes how fast, not how far", () => {
    const sport = changed(run, T + 30_000, { level: 3 });
    expect(doneAt(sport, T + 30_000)).toBe(doneAt(run, T + 30_000));
    expect(endsAt(sport)).toBeLessThan(endsAt(run));
  });

  test("stopping ends it where it was", () => {
    const stopped = changed(run, T + 30_000, { stopped: true });
    expect(phaseAt(stopped, T + 40_000)).toBe("cancelled");
    expect(doneAt(stopped, T + 40_000)).toBe(doneAt(run, T + 30_000));
  });
});

describe("a print under way", () => {
  const run = underWay(T, sending, 0.5);

  test("goes at a real printer's pace", () => {
    expect(phaseAt(run, T)).toBe("printing");
    expect(doneAt(run, T + 60_000)).toBeCloseTo(3750 + 60, 5);
    expect(endsAt(run)).toBeCloseTo(T + 3_750_000, -1);
  });

  test("knows its layer, for how long, and its place in the file", () => {
    // Half of our clock's 1000 s: 200 s into the second layer's 400.
    const place = placeAt(run, T);
    expect(place.layer).toBe(1);
    expect(place.offset).toBe(7000);
    expect(place.layerAge).toBeCloseTo(200 * 7.5, 5);
  });
});

describe("what a printer reports", () => {
  const idle = {
    printer_id: "x",
    online: true,
    state: "IDLE",
    chamber: 26,
    speed_level: 2,
    speed_percent: null,
  } as unknown as PrinterStatus;
  const run = underWay(T, sending, 0.5);
  const heat = hot(T, 250, 70);

  test("a Bambu names its layer, a Klipper its place in the file, a Prusa neither", () => {
    const bambu = statusAt(idle, "bambu", run, heat, T);
    expect(bambu).toMatchObject({ state: "RUNNING", percent: 50, layer: 2, total_layers: 3, file_position: null, job_key: "Clip-1234abcd" });
    expect(bambu.remaining_minutes).toBe(63);
    expect(statusAt(idle, "moonraker", run, heat, T)).toMatchObject({ vendor_state: "printing", layer: 2, file_position: 7000 });
    expect(statusAt(idle, "prusalink", run, heat, T)).toMatchObject({ percent: 50, layer: null, total_layers: null, file_position: null });
  });

  test("one that's switched off reports nothing", () => {
    const off = { ...idle, online: false };
    expect(statusAt(off, "bambu", run, heat, T)).toBe(off);
  });

  test("heaters take their time", () => {
    const cooling = heatedTo(heat, T, 0, 0);
    expect(heatAt(cooling, T).nozzle.current).toBe(250);
    expect(heatAt(cooling, T + 45_000).nozzle.current).toBeCloseTo(24 + 226 / Math.E, 3);
    expect(heatAt(cooling, T + 3_600_000).bed.current).toBeCloseTo(24, 1);
  });
});
