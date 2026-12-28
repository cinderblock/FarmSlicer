// What was used: over time, and of which filament. One series, so one colour
// and no legend; every column says its amount on hover, focus, or tap.
import { useState } from "react";
import { useJson } from "../../api";
import { grams, niceMax, usageBins, usageByFilament, type LogEntry } from "../../inventory";
import { Chips, Choice } from "../Choice";
import { EmptyState } from "../PageHeader";
import { InfoTip } from "../Tip";
import type { InventoryView } from "./hooks";
import { FilamentLabel } from "./shared";

/** Days shown, and days per column. */
const PERIODS = [
  { id: "7", label: "7 days", step: 1 },
  { id: "30", label: "30 days", step: 1 },
  { id: "91", label: "13 weeks", step: 7 },
  { id: "364", label: "52 weeks", step: 7 },
];

export default function UsageTab({ view }: { view: InventoryView }) {
  const [period, setPeriod] = useState("30");
  const [stockId, setStockId] = useState("");
  const { id, step } = PERIODS.find((p) => p.id === period)!;
  const days = Number(id);
  // One more: the oldest day starts at local midnight.
  const { data, error } = useJson<{ entries: LogEntry[] }>(`/api/inventory/usage?days=${days + 1}`);
  const stocks = view.inv!.stocks;
  const entries = (data?.entries ?? []).filter((e) => !stockId || e.stock_id === stockId);
  const bins = usageBins(entries, days, step);
  const total = bins.reduce((s, b) => s + b.grams, 0);
  const max = niceMax(Math.max(...bins.map((b) => b.grams)));
  const ours = entries.filter((e) => new Date(`${e.at.replace(" ", "T")}Z`) >= bins[0].from);
  const used = usageByFilament(ours);
  const day = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const name = (b: { from: Date }) => (step === 1 ? day(b.from) : `Week from ${day(b.from)}`);
  // Few enough date labels to fit a phone.
  const every = Math.ceil(bins.length / 3);

  return (
    <>
      <div className="list-toolbar inv-toolbar">
        <Chips ariaLabel="Period" value={period} onChange={setPeriod} options={PERIODS} />
        {stocks.length > 1 && (
          <Choice
            ariaLabel="Stock"
            value={stockId}
            onChange={setStockId}
            options={[{ id: "", label: "All" }, ...stocks.map((s) => ({ id: s.id, label: s.name }))]}
          />
        )}
      </div>
      {error && <p className="login-error">{error}</p>}
      {data && total === 0 && (
        <EmptyState icon="spool" title="Nothing used in this period">
          Prints take what they use off their spools when they end.
        </EmptyState>
      )}
      {total > 0 && (
        <>
          <section className="card inv-chart" aria-label="Filament used over time">
            <p className="inv-total">
              <strong>{grams(total)}</strong> <span className="hint">used, about {grams((total / days) * 7)} a week</span>
            </p>
            <div className="inv-plot">
              <span className="inv-axis" style={{ bottom: "100%" }}>
                {grams(max)}
              </span>
              <span className="inv-axis" style={{ bottom: "50%" }}>
                {grams(max / 2)}
              </span>
              <div className="inv-columns">
                {bins.map((b) => (
                  <InfoTip key={b.from.getTime()} className="inv-column" label={`${name(b)}: ${grams(b.grams)}`} text={`${name(b)}: ${grams(b.grams)}`}>
                    <span style={{ height: `${(b.grams / max) * 100}%` }} />
                  </InfoTip>
                ))}
              </div>
            </div>
            <div className="inv-dates" aria-hidden="true">
              {bins.map((b, i) => (
                <span key={b.from.getTime()}>{(bins.length - 1 - i) % every === 0 ? day(b.from) : ""}</span>
              ))}
            </div>
          </section>
          <table className="data-table inv-used">
            <thead>
              <tr>
                <th>Filament</th>
                <th>Used</th>
              </tr>
            </thead>
            <tbody>
              {used.map((u) => (
                <tr key={u.filament_id ?? ""}>
                  <td>
                    {u.filament_id ? (
                      <FilamentLabel filament={view.filaments.get(u.filament_id)} />
                    ) : (
                      <span className="hint">From spools nobody has named</span>
                    )}
                  </td>
                  <td>
                    <span className="inv-stack">
                      <span>
                        {grams(u.grams)} <span className="hint">{Math.round((u.grams / total) * 100)}%</span>
                      </span>
                      <span className="share-bar" aria-hidden="true">
                        <span className="share-fill inv-fill" style={{ width: `${(u.grams / total) * 100}%` }} />
                      </span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            From finished prints, and from what printers read off RFID spools (so that includes purging and prints started elsewhere).
          </p>
        </>
      )}
    </>
  );
}
