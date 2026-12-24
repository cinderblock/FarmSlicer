// The Slice page's recent slices (kept in this browser, sliceCache.ts): each
// with what it changes from the slice on screen, its time and filament.
// Show one, compare it with the one on screen, take its settings back to
// the plate, forget it; and how many to keep.

import { useState } from "react";
import { formatDuration } from "../api";
import { clearSlices, deleteSlice, getLimits, setLimits } from "../sliceCache";
import { changeSummary, inputsDiff, type SliceEntry } from "../sliceHistory";
import { sliceTime } from "../useSliceHistory";
import { Tip, TipLines } from "./Tip";
import { NumberBox } from "./Fields";

const GB = 1024 ** 3;

/** "0.5 MB", "12 MB". */
const megabytes = (bytes: number) => {
  const mb = bytes / 1024 ** 2;
  return `${mb < 10 ? mb.toFixed(1) : mb.toFixed(0)} MB`;
};

interface Props {
  entries: SliceEntry[];
  /** The job on screen. */
  current: string;
  /** The job it's compared with, if any. */
  comparing: string | null;
  onShow: (e: SliceEntry) => void;
  onCompare: (e: SliceEntry | null) => void;
  /** Put the slice's models and settings back on the plate. */
  onRestore: (e: SliceEntry) => void;
}

export default function SliceHistory({ entries, current, comparing, onShow, onCompare, onRestore }: Props) {
  const [limits, setLimitsState] = useState(getLimits);
  const shown = entries.find((e) => e.jobId === current);
  if (entries.length === 0) return null;
  const keep = entries.filter((e) => e.jobId === current || e.jobId === comparing).map((e) => e.key);
  const changeLimits = (next: typeof limits) => {
    setLimitsState(next);
    void setLimits(next, keep);
  };
  const bytes = entries.reduce((n, e) => n + e.gcodeBytes, 0);

  return (
    <details className="slice-history" open>
      <summary>
        Recent slices <span className="hint">({entries.length}, kept in this browser)</span>
      </summary>
      <ul>
        {entries.map((e) => {
          const isCurrent = e.jobId === current;
          const isCompared = e.jobId === comparing;
          const changes = shown && !isCurrent ? inputsDiff(shown.inputs, e.inputs) : [];
          const pick = (
            <button className="slice-history-pick" onClick={() => onShow(e)} disabled={isCurrent}>
              <span className="slice-history-when">{sliceTime(e.createdAt)}</span>
              <span className="slice-history-what">
                {isCurrent ? "on screen" : shown ? changeSummary(changes) : e.inputs.models.map((m) => m.name).join(", ")}
              </span>
              <span className="slice-history-stats">
                {e.stats
                  ? `${formatDuration(e.stats.printTimeSec)} · ${(e.stats.filamentG ?? 0).toFixed(1)} g${e.stats.plates > 1 ? ` · ${e.stats.plates} plates` : ""}`
                  : "…"}
              </span>
            </button>
          );
          return (
            <li key={e.key} className={`slice-history-row${isCurrent ? " current" : ""}${isCompared ? " compared" : ""}`}>
              {changes.length > 0 ? (
                <Tip text={<TipLines lines={changes.map((c) => `${c.label}: ${c.a ?? "default"} → ${c.b ?? "default"}`)} />}>
                  {pick}
                </Tip>
              ) : (
                pick
              )}
              <span className="slice-history-actions">
                {!isCurrent && (
                  <Tip text={e.stats ? "Compare with the slice on screen" : "Still slicing"}>
                    <button
                      className={`btn-sm${isCompared ? " active" : ""}`}
                      aria-pressed={isCompared}
                      onClick={() => onCompare(isCompared ? null : e)}
                      disabled={!e.stats}
                    >
                      Compare
                    </button>
                  </Tip>
                )}
                <Tip text="Restore this slice's models and settings">
                  <button className="btn-sm" onClick={() => onRestore(e)}>
                    Settings
                  </button>
                </Tip>
                <Tip text="Forget this slice in this browser. The job stays on the server.">
                  <button
                    className="btn-sm"
                    onClick={() => void deleteSlice(e.key)}
                    disabled={isCurrent || isCompared}
                    aria-label="Forget this slice"
                  >
                    ×
                  </button>
                </Tip>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="hint slice-history-limits">
        Keep the last{" "}
        <NumberBox
          label="Slices to keep"
          value={limits.count}
          onCommit={(count) => changeLimits({ ...limits, count })}
          min={1}
          max={100}
          whole
        />{" "}
        slices, up to{" "}
        <NumberBox
          label="G-code to keep, GB"
          value={+(limits.bytes / GB).toFixed(1)}
          onCommit={(gb) => changeLimits({ ...limits, bytes: Math.round(gb * GB) })}
          min={0.1}
          step={0.5}
        />{" "}
        GB of G-code ({megabytes(bytes)} now).{" "}
        <button className="btn-sm" onClick={() => void clearSlices()}>
          Forget them all
        </button>
      </div>
    </details>
  );
}
