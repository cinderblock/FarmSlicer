// What the G-code preview of a print needs: the plate's file, bed, and
// colours from its job, and where the printer is in it. For the print's page
// and the printer's camera window.

import { useMemo } from "react";
import { useJson } from "../../api";
import { bedFromConfig, jobColors, packagePlates, parseObject, printColors, type ColoredJob } from "../../jobConfig";
import type { PrinterCamera } from "../../printerCameras";
import type { PrinterStatus, PrintRecord } from "../../printers";
import type { Bed } from "../viewer/part";
import type { FilamentColors } from "./colors";
import type { PrintProgress } from "./live";

interface PrintJob extends ColoredJob {
  id: string;
  package_json: string | null;
}

/** The print's G-code and how to show it (GcodePreview's props). */
export interface PrintLayers {
  source: { url: string };
  cacheKey: string;
  bed: Bed | null;
  filamentColors: FilamentColors;
  /** Where the print is, or where it stopped. */
  live: PrintProgress | null;
  /** The printer's own camera, if it has one and its place is known. */
  view: PrinterCamera | null;
}

/** What the preview follows: the printer while this print runs on it, where
 *  it stopped once it has ended. */
export function printProgress(print: PrintRecord, status: PrinterStatus | undefined): PrintProgress | null {
  if (print.status === "finished") return { done: true };
  const printing = print.status === "printing" || print.status === "paused";
  if (printing && status?.online) {
    if (status.layer == null && status.percent == null && status.file_position == null) return null;
    return {
      filePosition: status.file_position,
      layer: status.layer,
      totalLayers: status.total_layers,
      percent: status.percent,
      speedPercent: status.speed_percent,
      paused: print.status === "paused",
      layerAge: print.layer_age,
    };
  }
  if ((print.status === "failed" || print.status === "cancelled") && print.started_at && print.progress > 0) {
    return { percent: print.progress, ended: true };
  }
  if (printing) return { percent: print.progress };
  return null;
}

/** null while there's no print, or none whose G-code the viewer may see.
 *  `wanted`: false puts off asking for the job. */
export function usePrintLayers(
  print: PrintRecord | null | undefined,
  view: PrinterCamera | null,
  status: PrinterStatus | undefined,
  wanted = true,
): PrintLayers | null {
  const job = useJson<PrintJob>(wanted && print?.job_id && print.name ? `/api/jobs/${print.job_id}` : null).data;
  const plates = useMemo(() => packagePlates(job?.package_json), [job?.package_json]);
  const plate = plates.find((p) => p.index === print?.plate) ?? null;
  const bed = useMemo(() => bedFromConfig(parseObject(job?.config_json)), [job?.config_json]);
  const filamentColors = useMemo(
    () => printColors(print?.filament_colors, job ? jobColors(job, plate) : []),
    [print?.filament_colors, job, plate],
  );
  const jobId = print?.job_id ?? null;
  const plateIndex = print?.plate ?? 1;
  const source = useMemo(() => (jobId ? { url: `/api/jobs/${jobId}/gcode?plate=${plateIndex}` } : null), [jobId, plateIndex]);
  if (!print || !source) return null;
  return {
    source,
    cacheKey: `${jobId}:${plateIndex}`,
    bed,
    filamentColors,
    live: printProgress(print, status),
    view,
  };
}
