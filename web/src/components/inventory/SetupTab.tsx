// Stocks and who runs them, when to warn, and the list of filaments.
import { useState } from "react";
import { apiJson } from "../../auth";
import { useJson } from "../../api";
import { filamentName, hostname, matches, money, type Filament, type Inventory, type Stock } from "../../inventory";
import type { Printer } from "../../printers";
import { CheckField } from "../Choice";
import { InputField, NumberInput, SearchField } from "../FormFields";
import FilamentForm from "./FilamentForm";
import { useAct, type InventoryView } from "./hooks";
import { ConfirmButton, FilamentLabel } from "./shared";

export default function SetupTab({ view }: { view: InventoryView }) {
  const inv = view.inv!;
  return (
    <>
      {inv.can_manage_all && <Stocks inv={inv} reload={view.reload} />}
      {inv.can_manage_all && <Rules inv={inv} reload={view.reload} />}
      <Filaments view={view} />
    </>
  );
}

function Stocks({ inv, reload }: { inv: Inventory; reload: () => void }) {
  const [editing, setEditing] = useState("");
  const printers = useJson<Printer[]>("/api/printers").data ?? [];
  const printerName = (id: string) => printers.find((p) => p.id === id)?.name;
  const done = () => {
    setEditing("");
    reload();
  };
  return (
    <section className="inv-section">
      <h3>Stocks</h3>
      <p className="hint">
        Keep one stock for the farm, and one for anyone who buys their own. Any spool can go on any printer: what's used comes off the stock it belongs to.
      </p>
      {inv.stocks.map((s) =>
        editing === s.id ? (
          <StockForm key={s.id} stock={s} inv={inv} printers={printers} onDone={done} onClose={() => setEditing("")} />
        ) : (
          <div key={s.id} className="card inv-stock-card">
            <div className="inv-stack">
              <strong>
                {s.name} {s.is_default && <span className="status-badge status-queued">Default</span>}
              </strong>
              <span className="hint">
                {s.managers.length > 0 ? `Run by ${s.managers.map((m) => m.username).join(", ")}` : "Run by anyone who can manage filament"}
              </span>
              {s.printer_ids.length > 0 && (
                <span className="hint">New spools on {s.printer_ids.map(printerName).filter(Boolean).join(", ")} come from here first</span>
              )}
            </div>
            <button className="btn-sm" onClick={() => setEditing(s.id)}>
              Edit
            </button>
          </div>
        ),
      )}
      {editing === "new" ? (
        <StockForm inv={inv} printers={printers} onDone={done} onClose={() => setEditing("")} />
      ) : (
        <button className="btn-sm" onClick={() => setEditing("new")}>
          Add a stock
        </button>
      )}
    </section>
  );
}

function StockForm({
  stock,
  inv,
  printers,
  onDone,
  onClose,
}: {
  stock?: Stock;
  inv: Inventory;
  printers: Printer[];
  onDone: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(stock?.name ?? "");
  const [managers, setManagers] = useState(stock?.managers.map((m) => m.id) ?? []);
  const [homes, setHomes] = useState(stock?.printer_ids ?? []);
  const [isDefault, setDefault] = useState(stock?.is_default ?? false);
  const { busy, error, act } = useAct();
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  return (
    <form
      className="card access-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const body = { name, manager_ids: managers, printer_ids: homes, is_default: isDefault };
          if (stock) await apiJson(`/api/inventory/stocks/${stock.id}`, "PATCH", body);
          else await apiJson("/api/inventory/stocks", "POST", body);
          onDone();
        });
      }}
    >
      <InputField label="Name" value={name} onChange={setName} required maxLength={60} />
      {!!inv.people?.length && (
        <fieldset className="inv-checks">
          <legend className="field-label">Who runs it</legend>
          {inv.people.map((p) => (
            <CheckField key={p.id} selected={managers.includes(p.id)} onChange={(on) => setManagers((m) => toggle(m, p.id, on))}>
              {p.username}
            </CheckField>
          ))}
          <p className="hint">They count it, order for it, and get the warnings. Everyone can see it.</p>
        </fieldset>
      )}
      {printers.length > 0 && (
        <fieldset className="inv-checks">
          <legend className="field-label">Printers that use this stock first</legend>
          {printers.map((p) => (
            <CheckField key={p.id} selected={homes.includes(p.id)} onChange={(on) => setHomes((h) => toggle(h, p.id, on))}>
              {p.name}
            </CheckField>
          ))}
          <p className="hint">When a new RFID spool shows up in one of them, it's taken off this stock's shelf if it has that filament.</p>
        </fieldset>
      )}
      {!stock?.is_default && (
        <CheckField selected={isDefault} onChange={setDefault}>
          Make this the default stock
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
        {stock && !stock.is_default && (
          <ConfirmButton
            question={`Delete ${stock.name}?`}
            confirm="Delete"
            disabled={busy}
            onConfirm={() =>
              void act(async () => {
                await apiJson(`/api/inventory/stocks/${stock.id}`, "DELETE");
                onDone();
              })
            }
          >
            Delete
          </ConfirmButton>
        )}
      </span>
    </form>
  );
}

function Rules({ inv, reload }: { inv: Inventory; reload: () => void }) {
  const [lead, setLead] = useState<number | null>(inv.settings.lead_days);
  const [cover, setCover] = useState<number | null>(inv.settings.cover_days);
  const { busy, error, act } = useAct();
  const same = lead === inv.settings.lead_days && cover === inv.settings.cover_days;
  return (
    <form
      className="inv-section access-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await apiJson("/api/inventory/settings", "PUT", { lead_days: lead, cover_days: cover });
          reload();
        });
      }}
    >
      <h3>When to order</h3>
      <p className="hint">
        FarmSlicer goes by the last 60 days of use. A filament with a minimum of its own (on the Stock tab) also counts as low below that.
      </p>
      <div className="access-form-row">
        <NumberInput label="Warn when it lasts less than (days)" value={lead} onChange={setLead} min={1} max={365} required />
        <NumberInput label="Order enough for (days)" value={cover} onChange={setCover} min={1} max={365} required />
      </div>
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || same}>
          Save
        </button>
      </span>
    </form>
  );
}

function Filaments({ view }: { view: InventoryView }) {
  const inv = view.inv!;
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Filament | "new" | null>(null);
  const rows = inv.filaments
    .filter((f) => matches(f, query))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || filamentName(a).localeCompare(filamentName(b)));
  const form = (f?: Filament) => (
    <FilamentForm
      key={f?.id ?? "new"}
      filament={f}
      currency={inv.currency}
      onClose={() => setEditing(null)}
      onSaved={() => {
        setEditing(null);
        view.reload();
      }}
    />
  );
  return (
    <section className="inv-section">
      <h3>Filaments</h3>
      <div className="list-toolbar inv-toolbar">
        <SearchField label="Find a filament" placeholder="Find a filament" value={query} onChange={setQuery} />
        <span className="inv-toolbar-actions">
          <button className="btn-sm" onClick={() => setEditing("new")}>
            New filament
          </button>
        </span>
      </div>
      {editing === "new" && <div className="card">{form()}</div>}
      {rows.length > 0 && (
        <table className="data-table cards">
          <thead>
            <tr>
              <th>Filament</th>
              <th>Supplier</th>
              <th>Price</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((f) =>
              editing !== null && editing !== "new" && editing.id === f.id ? (
                <tr key={f.id} className="inv-edit-row">
                  <td colSpan={4}>{form(f)}</td>
                </tr>
              ) : (
                <tr key={f.id}>
                  <td className="cell-title">
                    <FilamentLabel
                      filament={f}
                      detail={[f.brand, f.archived ? "not bought any more" : !f.reorder && "never put on orders"].filter(Boolean).join(", ")}
                    />
                  </td>
                  <td data-label="Supplier">
                    {f.url ? (
                      <a href={f.url} target="_blank" rel="noreferrer">
                        {f.supplier || hostname(f.url)}
                      </a>
                    ) : (
                      f.supplier || "—"
                    )}
                  </td>
                  <td data-label="Price">{f.price != null ? money(f.price, inv.currency) : "—"}</td>
                  <td className="cell-actions">
                    <button className="btn-sm" onClick={() => setEditing(f)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
