// What there is of each filament, what's low first, and the forms that
// change it: counting the shelf, adding spools, minimum and target.
import { useState } from "react";
import { useNavigate } from "react-router";
import { apiJson } from "../../auth";
import { useJson } from "../../api";
import {
  byUrgency,
  countLines,
  filamentName,
  grams,
  lasts,
  matches,
  spoolCount,
  type CatalogEntry,
  type Filament,
  type Inventory,
  type Level,
  type Stock,
} from "../../inventory";
import { CheckField, Choice, SelectField } from "../Choice";
import { NumberInput, SearchField } from "../FormFields";
import { EmptyState } from "../PageHeader";
import FilamentForm from "./FilamentForm";
import LoadSpool from "./LoadSpool";
import { filamentOptions, useAct, type InventoryView } from "./hooks";
import { FilamentLabel, LevelBadge, Swatch } from "./shared";

type Panel = "count" | "add" | null;

export default function StockTab({ view, onOrders }: { view: InventoryView; onOrders: () => void }) {
  const inv = view.inv!;
  const mine = inv.stocks.filter((s) => s.can_manage);
  const [stockId, setStockId] = useState("");
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [editing, setEditing] = useState("");

  const rows = inv.levels
    .filter((l) => (!stockId || l.stock_id === stockId) && matches(view.filaments.get(l.filament_id), query))
    .filter((l) => !view.filaments.get(l.filament_id)?.archived || l.on_hand_g > 0)
    .filter((l) => l.on_hand_g > 0 || l.on_order > 0 || l.min_spools !== null || l.used_g > 0)
    .sort(byUrgency(view.filaments));
  const stockOf = (id: string) => inv.stocks.find((s) => s.id === id);
  const toOrder = inv.levels.filter((l) => l.order_spools > 0 && stockOf(l.stock_id)?.can_manage);
  const close = () => setPanel(null);

  return (
    <>
      <div className="list-toolbar inv-toolbar">
        {inv.stocks.length > 1 && (
          <Choice
            ariaLabel="Stock"
            value={stockId}
            onChange={setStockId}
            options={[{ id: "", label: "All" }, ...inv.stocks.map((s) => ({ id: s.id, label: s.name }))]}
          />
        )}
        <SearchField label="Find a filament" placeholder="Find a filament" value={query} onChange={setQuery} />
        {mine.length > 0 && (
          <span className="inv-toolbar-actions">
            <button className="btn-sm" aria-expanded={panel === "count"} onClick={() => setPanel(panel === "count" ? null : "count")}>
              Count the shelf
            </button>
            <button className="btn-sm" aria-expanded={panel === "add"} onClick={() => setPanel(panel === "add" ? null : "add")}>
              Add spools
            </button>
            {toOrder.length > 0 && (
              <button className="btn-sm btn-accent" onClick={onOrders}>
                See what to order ({toOrder.length})
              </button>
            )}
          </span>
        )}
      </div>
      {panel === "count" && <CountShelf inv={inv} stocks={mine} onDone={view.reload} onClose={close} />}
      {panel === "add" && <AddSpools view={view} stocks={mine} onClose={close} />}

      <UnknownTrays view={view} />

      {rows.length === 0 ? (
        query || stockId ? (
          <EmptyState icon="search" title="Nothing matches">
            Try another stock or fewer words.
          </EmptyState>
        ) : (
          <EmptyState icon="spool" title="No filament yet">
            Spools with an RFID tag show up by themselves once they're in a printer. Count what's on the shelf to add the rest.
          </EmptyState>
        )
      ) : (
        <table className="data-table cards inv-stock">
          <thead>
            <tr>
              <th>Filament</th>
              {inv.stocks.length > 1 && <th>Stock</th>}
              <th>On hand</th>
              <th>Lasts</th>
              <th>Level</th>
              {mine.length > 0 && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const key = `${l.stock_id}|${l.filament_id}`;
              const stock = stockOf(l.stock_id);
              return (
                <StockRow
                  key={key}
                  level={l}
                  stock={stock}
                  view={view}
                  manages={mine.length > 0}
                  editing={editing === key}
                  onEdit={(on) => setEditing(on ? key : "")}
                />
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

function StockRow({
  level: l,
  stock,
  view,
  manages,
  editing,
  onEdit,
}: {
  level: Level;
  stock: Stock | undefined;
  view: InventoryView;
  manages: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
}) {
  const f = view.filaments.get(l.filament_id);
  const several = view.inv!.stocks.length > 1;
  const { lead_days } = view.inv!.settings;
  const why = [
    l.min_spools !== null && `at least ${spoolCount(l.min_spools)}`,
    l.state === "low" && l.days_left !== null && l.days_left < lead_days && `less than ${lead_days} days left`,
  ].filter(Boolean);
  const spools = [l.sealed > 0 && `${l.sealed} unopened`, l.open > 0 && `${l.open} open`].filter(Boolean).join(", ");
  return (
    <>
      <tr>
        <td className="cell-title">
          <FilamentLabel filament={f} />
        </td>
        {several && <td data-label="Stock">{stock?.name}</td>}
        <td data-label="On hand">
          <span className="inv-stack">
            <strong>{grams(l.on_hand_g)}</strong>
            <span className="hint">
              {spools || "none"}
              {l.on_order > 0 && `, ${l.on_order} on order`}
            </span>
          </span>
        </td>
        <td data-label="Lasts">
          <span className="inv-stack">
            <span>{lasts(l.days_left) || "—"}</span>
            {l.per_day_g > 0 && <span className="hint">{grams(l.per_day_g * 7)} a week</span>}
          </span>
        </td>
        <td data-label="Level">
          <span className="inv-stack">
            <LevelBadge level={l} />
            {why.length > 0 && <span className="hint">{why.join(", ")}</span>}
          </span>
        </td>
        {manages && (
          <td className="cell-actions">
            {stock?.can_manage && (
              <button className="btn-sm" aria-expanded={editing} onClick={() => onEdit(!editing)}>
                Change
              </button>
            )}
          </td>
        )}
      </tr>
      {editing && f && stock && (
        <tr className="inv-edit-row">
          <td colSpan={several ? 6 : 5}>
            <StockEditor level={l} filament={f} stock={stock} view={view} onClose={() => onEdit(false)} />
          </td>
        </tr>
      )}
    </>
  );
}

/** One filament in one stock: the count, when to warn, and moving spools. */
function StockEditor({
  level: l,
  filament,
  stock,
  view,
  onClose,
}: {
  level: Level;
  filament: Filament;
  stock: Stock;
  view: InventoryView;
  onClose: () => void;
}) {
  const [unopened, setUnopened] = useState<number | null>(l.unopened);
  const [min, setMin] = useState(l.min_spools);
  const [target, setTarget] = useState(l.target_spools);
  const others = view.inv!.stocks.filter((s) => s.id !== stock.id);
  const [to, setTo] = useState(others[0]?.id ?? "");
  const [moving, setMoving] = useState<number | null>(1);
  const [about, setAbout] = useState(false);
  const { busy, error, act } = useAct();
  const where = { stock_id: stock.id, filament_id: filament.id };

  if (about)
    return (
      <FilamentForm
        filament={filament}
        currency={view.inv!.currency}
        onClose={() => setAbout(false)}
        onSaved={() => {
          setAbout(false);
          view.reload();
        }}
      />
    );
  return (
    <div className="access-form inv-editor">
      <strong className="inv-phone-only">{filamentName(filament)}</strong>
      <form
        className="access-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await apiJson("/api/inventory/levels", "PUT", { ...where, min_spools: min, target_spools: target });
            if (unopened !== null && unopened !== l.unopened)
              await apiJson("/api/inventory/counts", "PUT", {
                stock_id: stock.id,
                counts: [{ filament_id: filament.id, unopened }],
              });
            view.reload();
            onClose();
          });
        }}
      >
        <div className="access-form-row">
          <NumberInput
            label="Unopened spools"
            value={unopened}
            onChange={setUnopened}
            min={0}
            whole
            required
            hint={l.labelled > 0 ? `Not counting ${l.labelled} with a number` : undefined}
          />
          <NumberInput label="Warn below (spools)" value={min} onChange={setMin} min={0} placeholder="By use only" />
          <NumberInput label="Order up to (spools)" value={target} onChange={setTarget} min={min ?? 0} placeholder="By use" />
        </div>
        {error && <p className="login-error">{error}</p>}
        <span className="role-editor-actions">
          <button className="btn-sm btn-accent" type="submit" disabled={busy}>
            Save
          </button>
          <button className="btn-sm" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-sm" type="button" onClick={() => setAbout(true)}>
            Price and supplier
          </button>
        </span>
      </form>
      {others.length > 0 && l.unopened > 0 && (
        <form
          className="inv-move"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await apiJson("/api/inventory/move", "POST", { from: stock.id, to, filament_id: filament.id, spools: moving });
              view.reload();
              onClose();
            });
          }}
        >
          <NumberInput label="Move spools" value={moving} onChange={setMoving} min={1} max={l.unopened} whole required />
          {others.length > 1 && <Choice label="To" value={to} onChange={setTo} options={others.map((s) => ({ id: s.id, label: s.name }))} />}
          <button className="btn-sm" type="submit" disabled={busy}>
            {others.length > 1 ? "Move" : `Move to ${others[0].name}`}
          </button>
        </form>
      )}
    </div>
  );
}

function StockChoice({ stocks, value, onChange }: { stocks: Stock[]; value: string; onChange: (id: string) => void }) {
  if (stocks.length < 2) return null;
  return <Choice label="Stock" value={value} onChange={onChange} options={stocks.map((s) => ({ id: s.id, label: s.name }))} />;
}

/** Walk along the shelf: one product line at a time, a number per colour. */
function CountShelf({ inv, stocks, onDone, onClose }: { inv: Inventory; stocks: Stock[]; onDone: () => void; onClose: () => void }) {
  const catalog = useJson<CatalogEntry[]>("/api/inventory/catalog").data;
  const lines = countLines(inv.filaments, catalog ?? []);
  const [stockId, setStockId] = useState(stocks[0].id);
  const [picked, setPicked] = useState("");
  // By stock, then colour: what's typed stays when one looks at another.
  const [counts, setCounts] = useState<Record<string, Record<string, number>>>({});
  const [creating, setCreating] = useState(false);
  const [saved, setSaved] = useState("");
  const { busy, error, act } = useAct();
  const line = lines.find((l) => l.name === picked) ?? lines[0];
  const now = (stock: string, id?: string) => inv.levels.find((l) => l.stock_id === stock && l.filament_id === id)?.unopened ?? 0;
  const rows = lines.flatMap((l) => l.rows);
  const changed = stocks
    .map((s) => ({
      stock_id: s.id,
      rows: rows.filter((r) => counts[s.id]?.[r.key] !== undefined && counts[s.id][r.key] !== now(s.id, r.filament?.id)),
    }))
    .filter((s) => s.rows.length > 0);
  const changes = changed.reduce((n, s) => n + s.rows.length, 0);

  const save = () =>
    act(async () => {
      for (const s of changed) {
        await apiJson("/api/inventory/counts", "PUT", {
          stock_id: s.stock_id,
          counts: s.rows.map((r) => ({
            ...(r.filament ? { filament_id: r.filament.id } : { catalog: { filament_id: r.catalog!.filament_id, color: r.color } }),
            unopened: counts[s.stock_id][r.key],
          })),
        });
        setCounts((c) => ({ ...c, [s.stock_id]: {} }));
      }
      setSaved("Saved.");
      onDone();
    });

  return (
    <section className="card inv-panel" aria-label="Count the shelf">
      <h3>Count the shelf</h3>
      <p className="hint">How many unopened spools of each colour? Leave out spools with a number on their label.</p>
      <div className="access-form-row">
        <StockChoice stocks={stocks} value={stockId} onChange={setStockId} />
        <SelectField
          label="Filament"
          value={line?.name ?? ""}
          onChange={setPicked}
          sections={[
            { title: "Yours", options: lines.filter((l) => l.ours).map((l) => ({ id: l.name, label: l.name })) },
            { title: "Other filaments", options: lines.filter((l) => !l.ours).map((l) => ({ id: l.name, label: l.name })) },
          ].filter((s) => s.options.length > 0)}
        />
      </div>
      {creating ? (
        <FilamentForm
          currency={inv.currency}
          onClose={() => setCreating(false)}
          onSaved={(f) => {
            setCreating(false);
            setPicked([f.brand, f.name].filter(Boolean).join(" "));
            onDone();
          }}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="inv-count-grid">
            {line?.rows.map((r) => (
              <div key={r.key} className="inv-count">
                <Swatch color={r.color} />
                <span className="inv-count-name">{r.color_name || r.color || "No colour"}</span>
                <NumberInput
                  ariaLabel={`${r.color_name || r.color}, unopened spools`}
                  value={counts[stockId]?.[r.key] ?? now(stockId, r.filament?.id)}
                  onChange={(v) => {
                    setCounts((c) => ({ ...c, [stockId]: { ...c[stockId], [r.key]: v ?? 0 } }));
                    setSaved("");
                  }}
                  min={0}
                  max={1000}
                  whole
                />
              </div>
            ))}
          </div>
          {error && <p className="login-error">{error}</p>}
          <span className="role-editor-actions">
            <button className="btn-sm btn-accent" type="submit" disabled={busy || changes === 0}>
              Save count{changes > 1 && ` (${changes} changes)`}
            </button>
            <button className="btn-sm" type="button" onClick={onClose}>
              Close
            </button>
            <button className="btn-sm btn-ghost" type="button" onClick={() => setCreating(true)}>
              Filament not listed…
            </button>
            <span className="hint" role="status">
              {saved}
            </span>
          </span>
        </form>
      )}
    </section>
  );
}

/** New unopened spools: on the count, or numbered with labels to print. */
function AddSpools({ view, stocks, onClose }: { view: InventoryView; stocks: Stock[]; onClose: () => void }) {
  const navigate = useNavigate();
  const [stockId, setStockId] = useState(stocks[0].id);
  const [filamentId, setFilamentId] = useState("");
  const [n, setN] = useState<number | null>(1);
  const [labelled, setLabelled] = useState(false);
  const [creating, setCreating] = useState(false);
  const { busy, error, act } = useAct();
  if (creating)
    return (
      <section className="card inv-panel" aria-label="New filament">
        <FilamentForm
          currency={view.inv!.currency}
          onClose={() => setCreating(false)}
          onSaved={(f) => {
            setCreating(false);
            setFilamentId(f.id);
            view.reload();
          }}
        />
      </section>
    );
  return (
    <form
      className="card access-form inv-panel"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const made = await apiJson<{ spool_ids: number[] }>("/api/inventory/receive", "POST", {
            stock_id: stockId,
            filament_id: filamentId,
            spools: n,
            labelled,
          });
          if (made.spool_ids.length > 0) navigate(`/filament/labels?ids=${made.spool_ids.join(",")}`);
          else {
            view.reload();
            onClose();
          }
        });
      }}
    >
      <h3>Add spools</h3>
      <div className="access-form-row">
        <StockChoice stocks={stocks} value={stockId} onChange={setStockId} />
        <SelectField
          label="Filament"
          value={filamentId}
          onChange={setFilamentId}
          options={filamentOptions(view.filaments.values())}
          placeholder="Choose a filament"
          required
        />
        <NumberInput label="Unopened spools" value={n} onChange={setN} min={1} max={1000} whole required />
      </div>
      <CheckField selected={labelled} onChange={setLabelled}>
        Number each spool and print labels
      </CheckField>
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || !filamentId || !n}>
          {labelled ? "Add and print labels" : "Add"}
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-sm btn-ghost" type="button" onClick={() => setCreating(true)}>
          Filament not listed…
        </button>
      </span>
    </form>
  );
}

/** Spools in printers that nobody has named: their use isn't counted. */
function UnknownTrays({ view }: { view: InventoryView }) {
  const trays = view.inv!.unknown_trays;
  const [open, setOpen] = useState("");
  if (trays.length === 0) return null;
  const chosen = trays.find((t) => `${t.printer_id}|${t.slot}` === open);
  return (
    <section className="card inv-panel" aria-label="Unknown spools">
      <h3>Which spools are these?</h3>
      <p className="hint">Say what's loaded, and prints take what they use off that spool.</p>
      <div className="inv-unknown">
        {trays.map((t) => {
          const key = `${t.printer_id}|${t.slot}`;
          return (
            <button key={key} className="btn-sm" aria-expanded={open === key} onClick={() => setOpen(open === key ? "" : key)}>
              {t.color && <Swatch color={t.color} />}
              {t.printer_name}, {t.label}
              {t.material && `: ${t.name ?? t.material}`}
            </button>
          );
        })}
      </div>
      {chosen && (
        <LoadSpool
          key={open}
          tray={chosen}
          label={`Spool in ${chosen.printer_name}, ${chosen.label}`}
          onClose={() => setOpen("")}
          onDone={() => {
            setOpen("");
            view.reload();
          }}
        />
      )}
    </section>
  );
}
