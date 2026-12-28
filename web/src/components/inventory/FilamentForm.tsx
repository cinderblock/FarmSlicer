// Something one can buy: what it is, and where and for how much.
import { useState } from "react";
import { apiJson } from "../../auth";
import type { Filament } from "../../inventory";
import { CheckField, ColorButton } from "../Choice";
import { InputField, NumberInput } from "../FormFields";
import { useAct } from "./hooks";

export default function FilamentForm({
  filament,
  currency,
  onSaved,
  onClose,
}: {
  /** The one to change; none = a new one. */
  filament?: Filament;
  currency: string;
  onSaved: (f: Filament) => void;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    brand: filament?.brand ?? "",
    name: filament?.name ?? "",
    material: filament?.material ?? "",
    color_name: filament?.color_name ?? "",
    color: filament?.color || "#808080",
    net_g: (filament?.net_g ?? 1000) as number | null,
    supplier: filament?.supplier ?? "",
    url: filament?.url ?? "",
    sku: filament?.sku ?? "",
    price: filament?.price ?? null,
    reorder: filament?.reorder ?? true,
    archived: filament?.archived ?? false,
  });
  const [allColors, setAllColors] = useState(false);
  const { busy, error, act } = useAct();
  const set = <K extends keyof typeof f>(key: K) => (value: (typeof f)[K]) => setF((x) => ({ ...x, [key]: value }));

  return (
    <form
      className="access-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const body = { ...f, all_colors: allColors };
          onSaved(
            filament
              ? await apiJson<Filament>(`/api/inventory/filaments/${filament.id}`, "PATCH", body)
              : await apiJson<Filament>("/api/inventory/filaments", "POST", body),
          );
        });
      }}
    >
      <h3>{filament ? `${filament.name}, ${filament.color_name || filament.color}` : "New filament"}</h3>
      <div className="access-form-row">
        <InputField label="Brand" value={f.brand} onChange={set("brand")} maxLength={60} placeholder="Bambu Lab" />
        <InputField label="Product line" value={f.name} onChange={set("name")} required maxLength={80} placeholder="PLA Matte" />
        <InputField label="Material" value={f.material} onChange={set("material")} required maxLength={32} placeholder="PLA" />
      </div>
      <div className="access-form-row">
        <InputField label="Colour name" value={f.color_name} onChange={set("color_name")} maxLength={60} placeholder="Jade White" />
        <div className="form-field">
          <span className="field-label">Colour</span>
          <ColorButton label="Colour" value={f.color} onChange={set("color")} />
        </div>
        <NumberInput label="Filament on a full spool (g)" value={f.net_g} onChange={set("net_g")} min={1} max={25000} required />
      </div>
      <div className="access-form-row">
        <InputField label="Supplier" value={f.supplier} onChange={set("supplier")} maxLength={80} hint="Orders are made per supplier" />
        <NumberInput label={`Price per spool (${currency})`} value={f.price} onChange={set("price")} min={0} />
        <InputField label="Item number" value={f.sku} onChange={set("sku")} maxLength={60} />
      </div>
      <InputField label="Link to buy it" value={f.url} onChange={set("url")} placeholder="https://" maxLength={1000} />
      {filament && (
        <CheckField selected={allColors} onChange={setAllColors}>
          Use this supplier, price, and weight for every colour of {filament.name}
        </CheckField>
      )}
      <CheckField selected={f.reorder} onChange={set("reorder")}>
        Put it on orders when it's low
      </CheckField>
      {filament && (
        <CheckField selected={f.archived} onChange={set("archived")}>
          We don't buy this any more: hide it from counts and orders
        </CheckField>
      )}
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy}>
          Save
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}
