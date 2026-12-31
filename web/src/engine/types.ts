// Shared types for the in-browser slicing engine (libslic3r compiled to
// WebAssembly, built by wasm/build.sh into public/wasm/).

export type EngineVariant = "st" | "mt";

export interface EngineManifest {
  engine: string;
  /** OrcaSlicer version the engine was built from, e.g. "2.4.2". */
  orca: string;
  variants: Partial<
    Record<EngineVariant, { js: string; wasm: string; data: string; bytes: number }>
  >;
  builtAt: string;
}

export interface SliceStats {
  printTimeSec: number;
  filamentG: number;
  filamentMm: number;
  layers: number;
}

/** JSON report produced by fs_slice (see wasm/bridge/farmslicer_wasm.cpp). */
export interface SliceReport {
  ok: boolean;
  cancelled: boolean;
  error: string | null;
  warnings: string[];
  /** Totals over every plate (layers: the tallest plate's). */
  stats: SliceStats;
  /** How many plates were sliced (engines from before several plates omit it). */
  plates?: number;
  /** MEMFS path of the sliced project, when one was asked for (engines built before packaging omit it). */
  package?: string | null;
}

/**
 * Where the model goes on the bed (crates/core/src/placement.rs): `rotation` is a
 * row-major 3x3 matrix applied to the model as loaded, `offset` the XY of the
 * rotated model's bounding-box centre relative to the bed centre (mm). The
 * model always rests on the bed.
 */
export interface Placement {
  rotation: number[];
  offset: [number, number];
}

/**
 * Every part on one plate (crates/core/src/placement.rs `PlateLayout`): `model` indexes
 * the job's models in order; a model can be placed several times (copies),
 * on any plate. A job's only part may go without a placement (centred as
 * loaded).
 */
export interface PlateLayout {
  objects: { model: number; placement?: Placement | null }[];
}

/** What a slice produces besides G-code (the server decides; see POST /api/jobs). */
export interface SliceOptions {
  /** Write a Bambu sliced project (.gcode.3mf). */
  package: boolean;
  printer_model_id: string;
  model_name: string;
  /** Thumbnail label; "" = none. */
  label: string;
  /** Thumbnail logo as RGBA rows, top-down. */
  logo?: { rgba: ArrayBuffer; width: number; height: number };
  /** Where a single-part job put the model; null/absent = centred as loaded (engines from before plates). */
  placement?: Placement | null;
  /** The only plate (null with several: engines from before them would slice just one). */
  plate?: PlateLayout | null;
  /** Every plate, in order; several need `package` (that's where they go). */
  plates?: PlateLayout[];
  /** The job's models, in order. */
  models?: { name: string }[];
  /** Changes by height (server::HeightChange). */
  height_changes?: HeightChange[];
}

/** From the first layer at or above `z` (mm): another filament, a pause, or a spool swap. */
export interface HeightChange {
  z: number;
  kind: "filament" | "pause" | "swap";
  /** `filament` changes: which one (1-based). */
  filament?: number;
  /** Only on this plate (1-based); left out: every plate. */
  plate?: number;
}

export interface SliceOutput {
  /** Plate 1's G-code. Backed by a plain ArrayBuffer (copied out of the engine heap), so it can go straight into a Blob. */
  gcode: Uint8Array<ArrayBuffer>;
  /** The sliced project, when SliceOptions.package asked for one and the engine supports it. */
  package: Uint8Array<ArrayBuffer> | null;
  report: SliceReport;
  /** Wall-clock slicing time in the worker, ms. */
  elapsedMs: number;
}

// --- worker protocol ---------------------------------------------------------

export type WorkerRequest =
  | { type: "init"; variant: EngineVariant; baseUrl: string; threads?: number }
  | { type: "slice"; id: number; models: { name: string; data: ArrayBuffer }[]; config: string; options?: SliceOptions }
  | { type: "cancel" };

export type WorkerResponse =
  | {
      type: "ready";
      version: { engine: string; orca: string; threads: boolean; placement?: boolean; plate?: boolean; plates?: boolean; live?: boolean };
      threadCount: number;
    }
  | { type: "init-error"; error: string }
  | { type: "progress"; id: number; percent: number; message: string }
  /** A frame of the live view (cxx/live_geometry.hpp), from engines that make them. */
  | { type: "live"; id: number; frame: ArrayBuffer }
  | { type: "done"; id: number; gcode: ArrayBuffer; package: ArrayBuffer | null; report: SliceReport; elapsedMs: number }
  | { type: "error"; id: number; error: string; report?: SliceReport };
