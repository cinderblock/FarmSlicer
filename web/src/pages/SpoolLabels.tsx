// /filament/labels?ids=1,2: labels for spools, to print. The QR code opens
// the spool's page. On a label printer each label is a page of its size; on
// a sheet they're laid out in a grid with cutting lines.
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { encode } from "uqr";
import { useJson } from "../api";
import { Chips } from "../components/Choice";
import { NumberInput } from "../components/FormFields";
import PageHeader, { EmptyState, Skeleton } from "../components/PageHeader";
import { useInventory } from "../components/inventory/hooks";
import { grams, type Filament, type Spool } from "../inventory";

const KEY = "farmslicer.labelSize";

interface Size {
  paper: "label" | "sheet";
  /** Millimetres. */
  width: number;
  height: number;
}

function savedSize(): Size {
  const usual: Size = { paper: "sheet", width: 60, height: 30 };
  try {
    return { ...usual, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Size>) };
  } catch {
    return usual;
  }
}

export default function SpoolLabelsPage() {
  const [params] = useSearchParams();
  const ids = (params.get("ids") ?? "").split(",").map(Number).filter(Boolean);
  const { filaments, inv } = useInventory();
  const open = useJson<Spool[]>("/api/inventory/spools").data;
  const [size, setSize] = useState(savedSize);
  const change = (c: Partial<Size>) => {
    const next = { ...size, ...c };
    localStorage.setItem(KEY, JSON.stringify(next));
    setSize(next);
  };
  const spools = ids.map((id) => open?.find((s) => s.id === id)).filter((s) => !!s);

  return (
    <div className="page inv-labels-page">
      <PageHeader
        title="Spool labels"
        icon="spool"
        actions={
          <button className="btn-sm btn-accent" disabled={spools.length === 0} onClick={() => window.print()}>
            Print {spools.length === 1 ? "the label" : `${spools.length} labels`}
          </button>
        }
      >
        Put each label on a spool of that filament. Scan it with a phone to put the spool in a printer or to see what's left.
      </PageHeader>
      <div className="access-form-row inv-noprint inv-label-size">
        <Chips
          label="Print on"
          value={size.paper}
          onChange={(paper) => change({ paper: paper as Size["paper"] })}
          options={[
            { id: "sheet", label: "Sheets of paper" },
            { id: "label", label: "Label printer" },
          ]}
        />
        <NumberInput label="Label width (mm)" value={size.width} onChange={(v) => change({ width: v ?? 60 })} min={30} max={150} />
        <NumberInput label="Label height (mm)" value={size.height} onChange={(v) => change({ height: v ?? 30 })} min={15} max={150} />
      </div>
      {size.paper === "label" && (
        <p className="hint inv-noprint">In the print dialog, choose Actual size (100%), no margins, and no headers and footers.</p>
      )}
      {(!open || !inv) && <Skeleton kind="cards" />}
      {open && spools.length === 0 && (
        <EmptyState icon="spool" title="No spools picked">
          Pick spools on the <Link to="/filament?tab=spools">Spools tab</Link>, then print their labels.
        </EmptyState>
      )}
      {/* A page per label, or plain sheets. */}
      <style>{size.paper === "label" ? `@page { size: ${size.width}mm ${size.height}mm; margin: 0; }` : "@page { margin: 10mm; }"}</style>
      {open && inv && (
        <div className={`inv-labels on-${size.paper}`}>
          {spools.map((s) => (
            <SpoolLabel key={s.id} spool={s} filament={filaments.get(s.filament_id)} size={size} />
          ))}
        </div>
      )}
      <p className="hint">
        <Link to="/filament?tab=spools">All spools</Link>
      </p>
    </div>
  );
}

function SpoolLabel({ spool, filament: f, size }: { spool: Spool; filament: Filament | undefined; size: Size }) {
  // Text to the size of the label, whichever way is tighter.
  const unit = Math.min(size.height / 30, size.width / 60);
  return (
    <div className="inv-label" style={{ width: `${size.width}mm`, height: `${size.height}mm`, fontSize: `${3.2 * unit}mm` }}>
      <QrCode text={`${window.location.origin}/filament/spools/${spool.id}`} label={`QR code for spool ${spool.id}`} />
      <div className="inv-label-text">
        <span className="inv-label-number">No. {spool.id}</span>
        <strong>{f?.name}</strong>
        <span>{f?.color_name || f?.color}</span>
        <span className="inv-label-small">{[f?.brand, f && grams(f.net_g).replace(" ", "\u00a0")].filter(Boolean).join(", ")}</span>
      </div>
    </div>
  );
}

function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: "M", border: 2 });
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg className="inv-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  );
}
