// The spools that are known one by one: opened ones, and unopened ones with
// a number. Pick some to print their labels.
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { localDate, useJson } from "../../api";
import { grams, matches, nowhere, type Spool } from "../../inventory";
import { CheckField, Chips } from "../Choice";
import { SearchField } from "../FormFields";
import { EmptyState } from "../PageHeader";
import type { InventoryView } from "./hooks";
import { FilamentLabel } from "./shared";

export default function SpoolsTab({ view }: { view: InventoryView }) {
  const navigate = useNavigate();
  const [state, setState] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const { data, error } = useJson<Spool[]>(`/api/inventory/spools${state ? `?state=${state}` : ""}`);
  const stocks = view.inv!.stocks;
  const stockName = (id: string) => stocks.find((s) => s.id === id)?.name;
  const number = /^#?(\d+)$/.exec(query.trim())?.[1];
  const rows = (data ?? []).filter((s) => (number ? String(s.id) === number : matches(view.filaments.get(s.filament_id), query)));

  return (
    <>
      <div className="list-toolbar inv-toolbar">
        <Chips
          ariaLabel="Which spools"
          value={state}
          onChange={setState}
          options={[
            { id: "", label: "All in stock" },
            { id: "open", label: "Open" },
            { id: "sealed", label: "Unopened" },
            { id: "empty", label: "Used up" },
          ]}
        />
        <SearchField label="Find a spool" placeholder="Number or filament" value={query} onChange={setQuery} />
        <span className="inv-toolbar-actions">
          <button
            className="btn-sm btn-accent"
            disabled={picked.length === 0}
            onClick={() => navigate(`/filament/labels?ids=${[...picked].sort((a, b) => a - b).join(",")}`)}
          >
            Print labels{picked.length > 0 && ` (${picked.length})`}
          </button>
        </span>
      </div>
      {error && <p className="login-error">{error}</p>}
      {data && rows.length === 0 && (
        <EmptyState icon="spool" title={query ? "Nothing matches" : "No spools here"}>
          {query
            ? "Try fewer words."
            : "Spools show up here once they're opened, or when you add them with a number. Unopened ones that are only counted are on the Stock tab."}
        </EmptyState>
      )}
      {rows.length > 0 && (
        <table className="data-table cards">
          <thead>
            <tr>
              <th>Label</th>
              <th>No.</th>
              <th>Filament</th>
              {stocks.length > 1 && <th>Stock</th>}
              <th>Left</th>
              <th>Where</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <td className="cell-select">
                  <CheckField
                    ariaLabel={`Print a label for spool ${s.id}`}
                    selected={picked.includes(s.id)}
                    onChange={(on) => setPicked((p) => (on ? [...p, s.id] : p.filter((x) => x !== s.id)))}
                  />
                </td>
                <td className="cell-title">
                  <Link to={`/filament/spools/${s.id}`}>No. {s.id}</Link>
                </td>
                <td data-label="Filament">
                  <FilamentLabel filament={view.filaments.get(s.filament_id)} />
                </td>
                {stocks.length > 1 && <td data-label="Stock">{stockName(s.stock_id)}</td>}
                <td data-label="Left">{s.state === "empty" ? "—" : s.state === "sealed" ? "Unopened" : <SpoolAmount spool={s} />}</td>
                <td data-label="Where">
                  {s.state === "empty" ? `Used up ${localDate(s.emptied_at)}` : (s.printer_name ?? (s.place || <span className="hint">{nowhere(s)}</span>))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** Grams left, with a bar. */
export function SpoolAmount({ spool: s }: { spool: Spool }) {
  const percent = Math.min(100, Math.max(0, (s.remaining_g / s.net_g) * 100));
  return (
    <span className="inv-stack">
      <span>
        {grams(s.remaining_g)} <span className="hint">{Math.round(percent)}%</span>
      </span>
      <span className="share-bar" aria-hidden="true">
        <span className="share-fill inv-fill" style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
}
