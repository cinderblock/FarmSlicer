// Say which spool is in a tray: one with a number, one off the shelf, or
// one nobody had counted. Used from the Filament page and printer cards.
import { useState } from "react";
import { apiJson } from "../../auth";
import { useJson } from "../../api";
import { filamentName, grams, inventoryChanged, type Filament, type Inventory, type Spool, type UnknownTray } from "../../inventory";
import { Choice, SelectField, type ChoiceSection } from "../Choice";
import { NumberInput } from "../FormFields";
import { useAct } from "./hooks";

/** The tray's own description, as a choice. */
const AS_REPORTED = "tray";

export default function LoadSpool({
  tray,
  label = "Spool",
  onDone,
  onClose,
}: {
  /** Of the field: which tray it's about, where that isn't clear. */
  label?: string;
  tray: Pick<UnknownTray, "printer_id" | "slot" | "material" | "name" | "color" | "tagged">;
  onDone: () => void;
  onClose: () => void;
}) {
  const inv = useJson<Inventory>("/api/inventory").data;
  const spools = useJson<Spool[]>("/api/inventory/spools").data;
  const [choice, setChoice] = useState("");
  const [stockId, setStockId] = useState("");
  const [left, setLeft] = useState<number | null>(null);
  const { busy, error, act } = useAct();
  if (!inv || !spools) return <p className="hint">Loading…</p>;

  const filaments = new Map(inv.filaments.map((f) => [f.id, f]));
  const fits = (f: Filament | undefined) => !!f && (!tray.material || f.material.toLowerCase() === tray.material.toLowerCase());
  const name = (id: string) => filamentName(filaments.get(id));
  const color = (id: string) => filaments.get(id)?.color || undefined;
  const home = inv.stocks.find((s) => s.printer_ids.includes(tray.printer_id)) ?? inv.stocks.find((s) => s.is_default);
  const stockName = (id: string) => inv.stocks.find((s) => s.id === id)?.name ?? "";
  // The tray's colour first.
  const near = (id: string) => Number(!!tray.color && color(id)?.toUpperCase() !== tray.color.toUpperCase());

  const sections: ChoiceSection[] = [
    {
      title: "Numbered spools",
      options: spools
        .filter((s) => !s.tagged && s.printer_id === null && fits(filaments.get(s.filament_id)))
        .sort((a, b) => near(a.filament_id) - near(b.filament_id) || a.id - b.id)
        .map((s) => ({
          id: `spool:${s.id}`,
          label: `No. ${s.id}: ${name(s.filament_id)}`,
          detail: `${s.state === "sealed" ? "Unopened" : `${grams(s.remaining_g)} left`}, ${stockName(s.stock_id)}${s.place ? `, ${s.place}` : ""}`,
          color: color(s.filament_id),
        })),
    },
    {
      title: "Open one from the shelf (the count goes down by 1)",
      options: inv.levels
        .filter((l) => l.unopened > 0 && fits(filaments.get(l.filament_id)))
        .sort((a, b) => near(a.filament_id) - near(b.filament_id))
        .map((l) => ({
          id: `shelf:${l.stock_id}:${l.filament_id}`,
          label: name(l.filament_id),
          detail: `${stockName(l.stock_id)}, ${l.unopened} unopened`,
          color: color(l.filament_id),
        })),
    },
    {
      title: "Already open, or never counted",
      options: [
        ...(tray.material
          ? [{ id: AS_REPORTED, label: `${tray.name ?? tray.material} (as set on the printer)`, color: tray.color ?? undefined }]
          : []),
        // A tag says what it is.
        ...(tray.tagged
          ? []
          : inv.filaments
              .filter((f) => !f.archived && fits(f))
              .map((f) => ({ id: `new:${f.id}`, label: filamentName(f), color: f.color || undefined }))),
      ],
    },
  ].filter((s) => s.options.length > 0);

  const [kind, a, b] = choice.split(":");
  const numbered = kind === "spool";
  const other = kind === "new" || kind === AS_REPORTED;
  const full = filaments.get(kind === "shelf" ? b : a)?.net_g ?? 1000;

  return (
    <form
      className="access-form inv-load"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await apiJson("/api/inventory/load", "POST", {
            printer_id: tray.printer_id,
            slot: tray.slot,
            ...(numbered
              ? { spool_id: Number(a) }
              : {
                  filament_id: kind === "shelf" ? b : kind === "new" ? a : undefined,
                  stock_id: kind === "shelf" ? a : stockId || undefined,
                  from_unopened: kind === "shelf",
                  remaining_g: left ?? undefined,
                }),
          });
          inventoryChanged();
          onDone();
        });
      }}
    >
      <div className="access-form-row">
        <SelectField label={label} value={choice} onChange={setChoice} sections={sections} placeholder="Choose the spool" />
        {other && inv.stocks.length > 1 && (
          <Choice
            label="Stock"
            value={stockId || (home?.id ?? "")}
            onChange={setStockId}
            options={inv.stocks.map((s) => ({ id: s.id, label: s.name }))}
          />
        )}
        {choice && !numbered && !tray.tagged && (
          <NumberInput
            label="Left on it (g)"
            value={left}
            onChange={setLeft}
            min={0}
            max={full * 1.2}
            placeholder={`${full} (full)`}
            hint="Without the empty spool's weight"
          />
        )}
      </div>
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || !choice}>
          Save
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}
