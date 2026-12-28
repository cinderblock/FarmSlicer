// Choosing a printer's tray for each of a plate's filaments, laid out the way
// the printer holds them: each AMS with its trays in order, AMS HT units and
// external spools, grouped by the nozzle they feed on dual-nozzle printers.
// By default only trays holding the filament's material can be picked.
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import Icon from "./Icon";
import { Tip } from "./Tip";
import {
  nozzleName,
  nozzleSide,
  sameMaterial,
  slotLabel,
  trayLayout,
  trayLeft,
  trayPosition,
  trayShort,
  traySpecialtyLabel,
  type FilamentUse,
  type PrinterStatus,
  type Tray,
  trayAmount,
  type TrayGroup,
} from "../printers";


/** What's left on a spool: grams or percent, with a level bar when the percent is known. */
export function TrayAmount({ tray }: { tray: Tray }) {
  const { left, low } = trayAmount(tray);
  return (
    <span className={`tray-left${low ? " low" : ""}${tray.remain == null ? " unknown" : ""}`}>
      {left}
      {tray.remain != null && (
        <span className="tray-level" aria-hidden>
          <span style={{ width: `${tray.remain}%` }} />
        </span>
      )}
    </span>
  );
}

/** Why a tray is a poor fit for a filament, shortest first; null = it fits. */
function mismatch(t: Tray, f: FilamentUse): string | null {
  if (!sameMaterial(t, f.material)) return f.material ? `not ${f.material}` : "other material";
  if (f.nozzle && t.nozzle && f.nozzle !== t.nozzle) return "other nozzle";
  if (trayShort(t, f.used_g)) return "not enough";
  if (t.specialty) return "specialty";
  return null;
}

export default function TrayPicker({
  status,
  filaments,
  mapping,
  onPick,
}: {
  status: PrinterStatus | null;
  filaments: FilamentUse[];
  /** Tray slot per filament (index = filament id - 1); -1 = none. */
  mapping: number[];
  onPick: (filamentId: number, slot: number) => void;
}) {
  const slotOf = (f: FilamentUse) => mapping[f.id - 1] ?? -1;
  const groups = trayLayout(status);
  const trays = groups.flatMap((g) => g.trays);
  const trayAt = (slot: number) => (slot < 0 ? undefined : trays.find((t) => t.slot === slot));

  // The filament being placed: the first without a tray, to start with.
  const [activeId, setActiveId] = useState(() => (filaments.find((f) => !trayAt(slotOf(f))) ?? filaments[0])?.id);
  const [matchOnly, setMatchOnly] = useState(true);
  const active = filaments.find((f) => f.id === activeId) ?? filaments[0];
  if (!active) return <p className="hint">The file doesn't say which filament.</p>;
  const current = slotOf(active);
  const material = active.material || "this material";

  const shown = (t: Tray) => !matchOnly || sameMaterial(t, active.material) || t.slot === current;
  const pickable = (t: Tray) => !!t.material && shown(t);
  const anyMatch = trays.some((t) => sameMaterial(t, active.material));
  const onlySpecialtyMatch = anyMatch && !trays.some((t) => sameMaterial(t, active.material) && !t.specialty);

  const pick = (slot: number, advance: boolean) => {
    onPick(active.id, slot);
    if (!advance) return;
    // On to the next filament that still needs a tray.
    const next = filaments.find((f) => f.id !== active.id && !trayAt(slotOf(f)));
    if (next) setActiveId(next.id);
  };

  // Arrow keys move through the pickable trays and choose as they go (a radio group).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button.ams-slot:not(:disabled)")];
    if (buttons.length === 0) return;
    e.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(at + step + buttons.length) % buttons.length];
    next.focus();
    pick(Number(next.dataset.slot), false);
  };

  // Which filaments sit in each tray (badges when there are several filaments).
  const usersOf = (slot: number) => filaments.filter((f) => slotOf(f) === slot).map((f) => f.id);
  const tabStop = trays.find((t) => t.slot === current && pickable(t))?.slot ?? trays.find(pickable)?.slot;

  const slotButton = (t: Tray) => {
    const checked = t.slot === current;
    const enabled = pickable(t);
    const why = t.material ? mismatch(t, active) : null;
    const users = filaments.length > 1 ? usersOf(t.slot) : [];
    const label = t.material ? `${t.name ?? t.material}, ${trayLeft(t)}` : "empty";
    const specNote = t.specialty ? `Specialty (${traySpecialtyLabel(t)}): used only when you choose it yourself` : undefined;
    const subName =
      t.name && t.name !== t.material
        ? t.name
        : t.specialty && t.specialty_reason && t.specialty_reason !== "Marked specialty"
          ? t.specialty_reason
          : "";
    const button = (
      <button
        key={t.slot}
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={`${slotLabel(t)}: ${label}${why ? `, ${why}` : ""}${specNote ? `, ${specNote}` : ""}`}
        data-slot={t.slot}
        disabled={!enabled}
        tabIndex={t.slot === tabStop ? 0 : -1}
        className={`ams-slot${checked ? " checked" : ""}${t.material ? "" : " empty"}${shown(t) ? "" : " filtered"}${t.specialty ? " specialty" : ""}${why && t.material ? " poor-fit" : ""}`}
        onClick={(e: MouseEvent) => pick(t.slot, e.detail > 0)}
      >
        <span className="ams-slot-pos">
          {trayPosition(t)}
          {t.specialty && <Icon name="sparkles" size={10} className="tray-specialty-icon" />}
        </span>
        <span className="ams-spool" style={t.color ? { background: t.color } : undefined}>
          {users.length > 0 && (
            <span className="ams-spool-users">
              {users.map((id) => (
                <span key={id} className={id === active.id ? "current" : undefined}>
                  {id}
                </span>
              ))}
            </span>
          )}
        </span>
        <span className="tray-material">{t.material ?? "Empty"}</span>
        {/* Every row is always there, so every tray and panel is the same height. */}
        <span className="ams-slot-name">{subName}</span>
        <span className="ams-slot-amount">{t.material && <TrayAmount tray={t} />}</span>
        <span className="ams-slot-warn">{why && shown(t) ? why : ""}</span>
      </button>
    );
    // Only on trays that can be picked: Tip keeps a disabled button focusable,
    // and the arrow keys (`:not(:disabled)`) would then choose it.
    return specNote && enabled ? (
      <Tip key={t.slot} text={specNote}>
        {button}
      </Tip>
    ) : (
      button
    );
  };

  const box = (g: TrayGroup) => {
    if (matchOnly && !g.trays.some(shown))
      return (
        <div key={g.key} className="ams-box collapsed">
          <span className="ams-box-label">{g.label}</span>
          <span className="ams-box-body hint">no {material}</span>
        </div>
      );
    return (
      <div key={g.key} className={`ams-box${g.trays.length === 1 ? " single" : ""}`}>
        <span className="ams-box-label">{g.label}</span>
        <div className="ams-slots">{g.trays.map(slotButton)}</div>
      </div>
    );
  };

  // Dual-nozzle printers: each nozzle's holders together, left then right.
  const sides = groups.some((g) => g.nozzle != null)
    ? ([1, 2, null] as const)
        .map((n) => ({ nozzle: n, groups: groups.filter((g) => g.nozzle === n) }))
        .filter((s) => s.groups.length > 0)
    : [{ nozzle: null, groups }];

  return (
    <div className="tray-picker">
      <div className="tray-picker-bar">
        <div className="filament-chips" role="radiogroup" aria-label="Filament to place">
          {filaments.map((f) => {
            const t = trayAt(slotOf(f));
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={f.id === active.id}
                className={`filament-chip${f.id === active.id ? " active" : ""}${t ? "" : " unmapped"}`}
                onClick={() => setActiveId(f.id)}
              >
                <span className="tray-color" style={{ background: f.color || undefined }} />
                <span>
                  {filaments.length > 1 && <strong>{f.id} </strong>}
                  {f.material || "Filament"}
                  <span className="hint">
                    {" "}
                    · {f.used_g.toFixed(1)} g{f.nozzle ? ` · ${nozzleName(f.nozzle)}` : ""}
                  </span>
                </span>
                <span aria-hidden>→</span>
                {t ? (
                  <>
                    <span className="tray-color" style={t.color ? { background: t.color } : undefined} />
                    <span className={mismatch(t, f) ? "tray-short" : undefined}>{slotLabel(t)}</span>
                  </>
                ) : (
                  <span className="tray-short">no tray</span>
                )}
              </button>
            );
          })}
        </div>
        <div className="segmented" role="radiogroup" aria-label="Trays to choose from">
          <button type="button" role="radio" aria-checked={matchOnly} className={matchOnly ? "active" : undefined} onClick={() => setMatchOnly(true)}>
            {active.material ? `${active.material} only` : "Same material"}
          </button>
          <button type="button" role="radio" aria-checked={!matchOnly} className={matchOnly ? undefined : "active"} onClick={() => setMatchOnly(false)}>
            All materials
          </button>
        </div>
      </div>

      {groups.length === 0 ? (
        <p className="hint">The printer reports no AMS or spool yet.</p>
      ) : (
        <>
          <div
            className="ams-layout"
            role="radiogroup"
            aria-label={`Tray for filament ${active.id} (${material})`}
            onKeyDown={onKeyDown}
          >
            {sides.map((s) => (
              <div key={s.nozzle ?? "any"} className="ams-side">
                {s.nozzle != null && <span className="ams-side-label">{nozzleSide(s.nozzle)} nozzle</span>}
                <div className="ams-boxes">{s.groups.map(box)}</div>
              </div>
            ))}
          </div>
          {matchOnly && !anyMatch && (
            <p className="hint">
              Nothing loaded is {material}. Load it, or choose from all materials.
            </p>
          )}
          {matchOnly && onlySpecialtyMatch && (
            <p className="hint">
              Only specialty {material} is loaded (never picked automatically). Click a specialty tray to use it on purpose.
            </p>
          )}
        </>
      )}
    </div>
  );
}
