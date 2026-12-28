// Small pieces the filament pages share.
import { useState, type ReactNode } from "react";
import { filamentName, type Filament, type Level } from "../../inventory";

export function Swatch({ color }: { color?: string | null }) {
  return <span className="filament-swatch" style={color ? { background: color } : undefined} aria-hidden="true" />;
}

/** A filament's colour, name, and maker. */
export function FilamentLabel({ filament, detail }: { filament: Filament | undefined; detail?: ReactNode }) {
  return (
    <span className="inv-filament">
      <Swatch color={filament?.color} />
      <span>
        <span className="inv-filament-name">{filamentName(filament)}</span>
        {(detail || filament?.brand) && <span className="hint">{detail ?? filament?.brand}</span>}
      </span>
    </span>
  );
}

export function LevelBadge({ level }: { level: Pick<Level, "state"> }) {
  if (level.state === "ok") return <span className="status-badge status-done">In stock</span>;
  if (level.state === "low") return <span className="status-badge inv-low">Low</span>;
  return <span className="status-badge status-failed">Out</span>;
}

/** A button that asks once more in its own place. */
export function ConfirmButton({
  children,
  question,
  confirm,
  onConfirm,
  disabled,
}: {
  children: ReactNode;
  question: string;
  /** The button that does it. */
  confirm: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="btn-sm btn-danger" disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  return (
    <span className="inv-confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        type="button"
        className="btn-sm btn-danger"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirm}
      </button>
      <button type="button" className="btn-sm" autoFocus onClick={() => setAsking(false)}>
        No
      </button>
    </span>
  );
}
