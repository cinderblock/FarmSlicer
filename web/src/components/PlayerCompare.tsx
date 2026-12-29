// The sliced model over a camera's picture, as that camera would see it, with
// a divider to swipe between the two: the video on the left of it, the model
// on the right. It shows what was printed at the moment on screen, live or
// long ago.
//
// It's over every video of a print, on printers whose camera we know
// (printerCameras.ts); live video only has it while the printer prints.
// The divider waits at the right edge; the model is only asked for once it's
// moved. Without a model it goes back there and says why.

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AT_REST, dragged, keyed, released, type Swipe } from "../compare";
import type { PrinterCamera } from "../printerCameras";
import CameraRender from "./preview/CameraRender";
import { pastPosition, timelapsePosition, type PrintCourse } from "./preview/past";
import type { ParsedGcode } from "./preview/types";
import { useGcode } from "./preview/useGcode";
import { useLivePosition } from "./preview/useLivePosition";
import type { PrintLayers } from "./preview/usePrintLayers";

/** The moment on screen: now, a time (Unix seconds), or a part of a timelapse. */
export type Moment = "live" | { at: number } | { part: number };

const NOTE_MS = 5000;
const NO_COURSE: PrintCourse = { started: null, ended: null, layers: [] };

interface Shown {
  view: PrinterCamera;
  moment: Moment;
  course: PrintCourse;
}

export default function PlayerCompare({
  view,
  what,
  missing,
  swipe,
  onSwipe,
  moment = "live",
  course = NO_COURSE,
}: {
  view: PrinterCamera;
  /** The print's G-code; null: none to show, and `missing` says why. */
  what: PrintLayers | null;
  missing: string;
  swipe: Swipe;
  onSwipe: (swipe: Swipe) => void;
  moment?: Moment;
  /** For moments in the past. */
  course?: PrintCourse;
}) {
  const frame = useRef<HTMLDivElement>(null);
  /** From the pointer to the grip, px; null while it isn't dragged. */
  const grab = useRef<number | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);

  const split = what ? swipe.split : 1;
  const giveUp = (why: string) => {
    grab.current = null;
    setNote(why);
    onSwipe(AT_REST);
  };
  const move = (next: Swipe) => {
    if (!what && next.split < 1) return giveUp(missing);
    if (next.split < 1) setNote("");
    onSwipe(next);
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Its own middle: at the edges the grip stays in the picture, off the line.
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = r.left + r.width / 2 - e.clientX;
  };
  const drag = (e: PointerEvent) => {
    if (grab.current === null) return;
    const r = frame.current!.getBoundingClientRect();
    const next = dragged((e.clientX + grab.current - r.left) / r.width);
    if (next.split !== split) move(next);
  };
  const drop = () => {
    if (grab.current === null) return;
    grab.current = null;
    if (swipe.held) onSwipe(released(swipe));
  };
  const key = (e: KeyboardEvent) => {
    const next = keyed({ split, held: false }, e.key, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    if (next.split !== split) move(next);
  };

  const percent = Math.round(split * 100);
  const shape = view.width / view.height;
  return (
    <div className="compare-area">
      <div className="compare" ref={frame} style={{ aspectRatio: shape, width: `min(100cqw, ${shape * 100}cqh)` }}>
        {split < 1 && what && (
          <>
            <Model what={what} split={split} shown={{ view, moment, course }} onFail={giveUp} />
            <div className="compare-line" style={{ left: `${split * 100}%` }} />
          </>
        )}
        {note && (
          <p className="compare-note" role="status">
            {note}
          </p>
        )}
        <div
          className={`compare-divider${split === 1 ? " compare-divider-rest" : ""}`}
          style={{ left: `clamp(20px, ${split * 100}%, 100% - 20px)` }}
          role="slider"
          tabIndex={0}
          aria-label="Compare the video with the model"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${percent}% video`}
          onPointerDown={down}
          onPointerMove={drag}
          onPointerUp={drop}
          onPointerCancel={drop}
          onKeyDown={key}
        >
          <span className="compare-hint" aria-hidden>
            Compare with model
          </span>
          <span className="compare-grip" aria-hidden />
        </div>
      </div>
    </div>
  );
}

interface ModelProps {
  what: PrintLayers;
  split: number;
  shown: Shown;
}

function Model({ onFail, ...props }: ModelProps & { onFail: (why: string) => void }) {
  const load = useGcode(props.what.source, { cacheKey: props.what.cacheKey });
  const failure = load.status === "error" ? load.message : null;
  const fail = useEffectEvent(onFail);
  useEffect(() => {
    if (failure !== null) fail(`Can't show the model. ${failure}`);
  }, [failure]);

  if (load.status === "ready") return <Picture parsed={load.parsed} {...props} />;
  return (
    <p className="compare-note" role="status">
      Loading the model…
    </p>
  );
}

function Picture({ parsed, what, split, shown }: ModelProps & { parsed: ParsedGcode }) {
  const { view, moment, course } = shown;
  const isLive = moment === "live";
  const now = useLivePosition(parsed, what.live, isLive);
  const position = isLive
    ? now && { layer: now.layer, upTo: now.upTo, nozzle: now.nozzle, exact: now.source === "layer" || now.source === "file" }
    : "at" in moment
      ? pastPosition(parsed, moment.at, course)
      : timelapsePosition(parsed, moment.part);
  // Nothing known of where the print is: the empty bed.
  const { layer, upTo, nozzle } = position ?? { layer: 0, upTo: 0, nozzle: null };
  return (
    <div className="compare-model" style={{ clipPath: `inset(0 0 0 ${split * 100}%)` }}>
      <CameraRender parsed={parsed} view={view} bed={what.bed} filamentColors={what.filamentColors} layer={layer} upTo={upTo} nozzle={nozzle} />
      <span className="compare-label">
        {position ? `${position.exact ? "Layer" : "About layer"} ${layer + 1} of ${parsed.layers.count}` : "Waiting for the first layer"}
      </span>
    </div>
  );
}
