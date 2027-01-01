// Web Worker: the cameras of the simulated printers, for every viewer in the
// page (socket.ts). Says what the server would (src/camera/mod.rs): a hello,
// the rate, then pictures.
import { parseGcode } from "../../../src/components/preview/parser";
import type { Sight } from "../../sight";
import { type Chamber, chamberOf } from "./chambers";
import { Easel } from "./easel";
import { Hand, sceneAt } from "./pose";
import { Print } from "./print";
import { nextOf, Pace, periodOf, restAfter, type Viewer } from "./turns";

/** Starts a viewer; the port is its own. */
export interface Look {
  printer: string;
  live: boolean;
  active: boolean;
  /** The visitor wants little moving. */
  calm: boolean;
}
/** To the worker, per viewer: it can take a picture, its priority, or it's gone. */
export type Word = "next" | "active" | "idle" | "gone";
/** From it: what goes to the camera view as it is; null: the camera hung up. */
export type Said = string | ArrayBuffer | null;

interface Looking extends Viewer, Look {
  port: MessagePort;
  /** What it was told its rate is. */
  rate: number;
  pace: Pace;
  /** What its last picture showed, when nothing in it moves. */
  showed: string;
}

/** Widths of the pictures: of the live view, and a preview's. */
const LIVE = 1320;
const PREVIEW = 880;
/** The sight of a printer stays good for so long (ms); in between, its print goes on. */
const FRESH = 700;
/** A print nobody has looked at for this long is put away. */
const FORGET = 60_000;
/** A hand redraws this often, in this many ways. */
const REDRAW = 200;
const TAKES = 4;

const CANT = "The demo can't show this printer's camera in this browser.";

interface Printer {
  sight: Sight;
  chamber: Chamber;
  hand: Hand;
  print: { id: string; print: Print } | null;
  /** When it was last drawn. */
  seen: number;
}

const viewers = new Set<Looking>();
const printers = new Map<string, Printer>();
/** One of each, for all the printers of a model. */
const chambers = new Map<string, Chamber | null>();
let easel: Easel | null = null;
let rested = 0;
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const say = (v: Looking, what: Said) => v.port.postMessage(what, what instanceof ArrayBuffer ? [what] : []);

function hangUp(v: Looking, why: string) {
  say(v, JSON.stringify({ type: "error", message: why }));
  say(v, null);
  viewers.delete(v);
}

/** The browser took the graphics card away: all of it has to be made again. */
function lost() {
  easel = null;
  printers.clear();
  chambers.clear();
  for (const v of viewers) hangUp(v, "The browser stopped the drawing. Trying again…");
}

async function ask<T>(url: string, read: (res: Response) => Promise<T>): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(error ?? `HTTP ${res.status}`);
  }
  return read(res);
}

/** The printer as it is now. null: nobody has drawn its model. */
async function look(id: string): Promise<Printer | null> {
  const had = printers.get(id);
  const now = Date.now();
  const sight = had && now - had.sight.at < FRESH ? had.sight : await ask(`/api/demo/cameras/${id}`, (r) => r.json() as Promise<Sight>);
  if (!chambers.has(sight.model)) chambers.set(sight.model, chamberOf(sight.model));
  const chamber = chambers.get(sight.model);
  if (!chamber) return null;
  const printer: Printer = had ?? { sight, chamber, hand: new Hand(), print: null, seen: now };
  printers.set(id, printer);
  printer.sight = sight;
  const there = sight.print;
  if (printer.print?.id !== there?.id) {
    printer.print?.print.dispose();
    printer.print = null;
    if (there) {
      const gcode = await ask(there.gcode, (r) => r.arrayBuffer());
      printer.print = { id: there.id, print: new Print(parseGcode(new Uint8Array(gcode)), there.colors, chamber.solids) };
    }
  }
  return printer;
}

async function draw(v: Looking): Promise<void> {
  easel ??= Easel.open(lost);
  if (!easel) return hangUp(v, CANT);
  const printer = await look(v.printer);
  if (!printer) return hangUp(v, CANT);
  const { sight, chamber, hand, print } = printer;
  const now = Date.now();
  printer.seen = now;
  const scene = sceneAt(sight, print?.print.parsed ?? null, chamber.parked, now);
  const plan = `${sight.print?.id} ${sight.print?.phase}`;
  const pose = hand.reach(scene.pose, plan, now);
  const moving = sight.print?.phase === "printing" || !hand.still;
  const width = Math.round((v.live ? LIVE : PREVIEW) * v.pace.scale);
  const showed = moving ? "" : `${plan} ${width}`;
  // A preview of a printer that stands still is one drawing. A camera's live
  // picture always flickers a little, and so does this.
  if (!v.live && showed && v.showed === showed) return;
  const take = !v.calm && (v.live || moving) ? Math.floor(now / REDRAW) % TAKES : 0;
  const started = performance.now();
  const picture = await easel.draw({ chamber, name: sight.name, print: print?.print ?? null, scene, pose, width, take });
  v.pace.took(performance.now() - started);
  rested = Date.now() + restAfter(v.live, v.pace.cost);
  v.showed = showed;
  if (!viewers.has(v)) return;
  tellRate(v);
  v.ready = false;
  say(v, picture);
}

/** Previews show their rate: as planned, or what this computer manages. */
function tellRate(v: Looking) {
  if (v.live) return;
  // They take turns.
  const round = [...viewers].reduce((ms, o) => ms + o.pace.cost + restAfter(o.live, o.pace.cost), 0);
  const fps = 1000 / Math.max(periodOf(v), round);
  const rate = fps >= 1 ? Math.round(fps) : Math.max(0.1, Math.round(fps * 10) / 10);
  if (rate === v.rate) return;
  v.rate = rate;
  say(v, JSON.stringify({ type: "rate", fps: rate }));
}

function putAway() {
  for (const [id, { seen, print }] of printers) {
    if (Date.now() - seen < FORGET) continue;
    print?.print.dispose();
    printers.delete(id);
  }
}

/** Draw for whoever is next, now or when it's time. */
function go() {
  clearTimeout(timer);
  if (busy) return;
  const next = nextOf(viewers, rested);
  if (!next) {
    timer = setTimeout(putAway, FORGET + 1000);
    return;
  }
  timer = setTimeout(async () => {
    const { viewer } = next;
    busy = true;
    viewer.drawn = Date.now();
    try {
      await draw(viewer);
    } catch (e) {
      // It tries again by itself. Gone meanwhile (a page on its way out): no matter.
      if (viewers.has(viewer)) hangUp(viewer, e instanceof Error ? e.message : String(e));
    }
    busy = false;
    putAway();
    go();
  }, Math.max(0, next.due - Date.now()));
}

self.onmessage = ({ data, ports: [port] }: MessageEvent<Look>) => {
  const viewer: Looking = { ...data, port, ready: true, drawn: 0, rate: 0, pace: new Pace(), showed: "" };
  port.onmessage = ({ data: word }: MessageEvent<Word>) => {
    if (word === "gone") viewers.delete(viewer);
    else if (word === "next") viewer.ready = true;
    else viewer.active = word === "active";
    go();
  };
  viewers.add(viewer);
  say(viewer, JSON.stringify({ type: "hello", kind: "jpeg" }));
  go();
};
