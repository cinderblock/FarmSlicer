import { useState } from "react";
import { apiJson } from "../auth";
import { errorText } from "../api";
import type { Capabilities, PrinterStatus, PrintRecord } from "../printers";
import { Choice, SelectField } from "./Choice";
import Icon from "./Icon";

/** Pause / resume / stop / speed for a print the viewer may control, as far
 * as the printer can do them. `url` defaults to the print's control endpoint;
 * admins use the printer's for prints started elsewhere. */
export default function PrintControls({
  print,
  url,
  capabilities,
  status,
  compact,
  onChange,
}: {
  print?: PrintRecord;
  url?: string;
  /** What the printer can do; unknown = everything. */
  capabilities?: Capabilities | null;
  /** The printer's live status, when known (pause vs resume, current speed). */
  status?: PrinterStatus | null;
  /** On one line, for a printer's card: the speed is always a list. */
  compact?: boolean;
  onChange?: () => void;
}) {
  const state = status?.state;
  const speed = status?.speed_level;
  const percent = status?.speed_percent ?? 100;
  const canPause = capabilities?.pause ?? true;
  const canStop = capabilities?.stop ?? true;
  const speedControl = capabilities === undefined ? "levels" : capabilities?.speed;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const endpoint = url ?? (print ? `/api/prints/${print.id}/control` : "");
  const paused = state ? state === "PAUSE" : print?.status === "paused";

  const setSpeed = async (change: { level: number } | { percent: number }) => {
    setBusy("speed");
    setError("");
    try {
      await apiJson(endpoint, "POST", { action: "speed", ...change });
      onChange?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const act = async (action: "pause" | "resume" | "stop") => {
    if (action === "stop" && !confirm(`Stop ${print?.name ?? "this print"}? It can't be resumed.`)) return;
    setBusy(action);
    setError("");
    try {
      await apiJson(endpoint, "POST", { action });
      onChange?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const speedLabel = compact ? (
    <>
      <Icon name="gauge" size={15} /> <span className="speed-word">Speed</span>
    </>
  ) : (
    "Speed"
  );

  if (!endpoint) return null;
  return (
    <span className={`print-controls${compact ? " compact" : ""}`}>
      {canPause &&
        (paused ? (
          <button className="btn-sm" disabled={!!busy} onClick={() => act("resume")}>
            <Icon name="play" size={13} /> {busy === "resume" ? "Resuming…" : "Resume"}
          </button>
        ) : (
          <button className="btn-sm" disabled={!!busy} onClick={() => act("pause")}>
            <Icon name="pause" size={13} /> {busy === "pause" ? "Pausing…" : "Pause"}
          </button>
        ))}
      {canStop && (
        <button className="btn-sm btn-danger" disabled={!!busy} onClick={() => act("stop")}>
          <Icon name="stop" size={13} /> {busy === "stop" ? "Stopping…" : "Stop"}
        </button>
      )}
      {speedControl === "levels" && (
        <Choice
          label={speedLabel}
          className="inline-field speed-select"
          value={String(speed ?? 2)}
          onChange={(v) => setSpeed({ level: Number(v) })}
          options={[
            { id: "1", label: "Silent" },
            { id: "2", label: "Standard" },
            { id: "3", label: "Sport" },
            { id: "4", label: "Ludicrous" },
          ]}
          disabled={!!busy}
          chips={compact ? 0 : 4}
        />
      )}
      {speedControl === "percent" && (
        <SelectField
          label={speedLabel}
          className="inline-field speed-select"
          value={String(percent)}
          onChange={(v) => setSpeed({ percent: Number(v) })}
          options={[...new Set([50, 75, 100, 125, 150, 200, percent])]
            .sort((a, b) => a - b)
            .map((p) => ({ id: String(p), label: `${p}%` }))}
          disabled={!!busy}
        />
      )}
      {error && <span className="printer-error">{error}</span>}
    </span>
  );
}
