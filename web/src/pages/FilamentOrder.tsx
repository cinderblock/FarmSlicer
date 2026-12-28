// /filament/orders/:id: one refill order, from draft to received. FarmSlicer
// never buys: someone opens the links, or sends the order to who does. It
// prints as a purchase request (index.css, @media print).
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { apiJson } from "../auth";
import { localDate, useJson } from "../api";
import { CheckField, SelectField } from "../components/Choice";
import { InputField, NumberInput } from "../components/FormFields";
import PageHeader, { Skeleton } from "../components/PageHeader";
import { OrderBadge } from "../components/inventory/OrdersTab";
import { filamentOptions, useAct, useInventory, type InventoryView } from "../components/inventory/hooks";
import { ConfirmButton, FilamentLabel } from "../components/inventory/shared";
import {
  grams,
  money,
  noPrice,
  orderMail,
  orderText,
  orderTitle,
  orderTotal,
  spoolCount,
  type FilamentOrder,
  type OrderLine,
  type OrderStatus,
} from "../inventory";

export default function FilamentOrderPage() {
  const { id } = useParams();
  const view = useInventory();
  const [rev, setRev] = useState(0);
  const { data: order, error } = useJson<FilamentOrder>(`/api/inventory/orders/${id}`, rev);
  if (error)
    return (
      <div className="page">
        <PageHeader title={`Order ${id}`} icon="spool" />
        <p className="login-error">{error}</p>
        <p className="hint">
          <Link to="/filament?tab=orders">All orders</Link>
        </p>
      </div>
    );
  if (!order || !view.inv)
    return (
      <div className="page">
        <Skeleton kind="rows" />
      </div>
    );
  return (
    <OrderView
      key={`${order.id}:${rev}:${order.status}`}
      order={order}
      view={view}
      reload={() => {
        setRev((r) => r + 1);
        view.reload();
      }}
    />
  );
}

type Draft = { filament_id: string; spools: number | null; price: number | null };

function OrderView({ order, view, reload }: { order: FilamentOrder; view: InventoryView; reload: () => void }) {
  const navigate = useNavigate();
  const { busy, error, act } = useAct();
  const [copied, setCopied] = useState("");
  const [receiving, setReceiving] = useState(false);
  const inv = view.inv!;
  const draft = order.status === "draft";
  const [supplier, setSupplier] = useState(order.supplier);
  const [note, setNote] = useState(order.note);
  const [lines, setLines] = useState<Draft[]>(() => order.lines.map(({ filament_id, spools, price }) => ({ filament_id, spools, price })));
  const dirty =
    supplier !== order.supplier ||
    note !== order.note ||
    JSON.stringify(lines) !== JSON.stringify(order.lines.map(({ filament_id, spools, price }) => ({ filament_id, spools, price })));

  const url = `/api/inventory/orders/${order.id}`;
  const save = () => apiJson(url, "PATCH", draft ? { supplier, note, lines: lines.map((l) => ({ ...l, spools: l.spools ?? 1 })) } : { note });
  const setStatus = (status: OrderStatus) =>
    act(async () => {
      if (dirty) await save();
      await apiJson(url, "PATCH", { status });
      reload();
    });

  // What the page shows and sends is what's on screen, saved or not.
  const shown: FilamentOrder = draft
    ? { ...order, supplier, note, lines: lines.map((l, i) => ({ id: i, received: 0, filament_id: l.filament_id, spools: l.spools ?? 1, price: l.price })) }
    : { ...order, note };
  const { total, unpriced } = orderTotal(shown);
  const stock = inv.stocks.length > 1 ? inv.stocks.find((s) => s.id === order.stock_id) : undefined;
  const text = orderText(shown, view.filaments, inv.currency, stock?.name);
  const toCome = order.lines.filter((l) => l.received < l.spools);
  const some = order.lines.some((l) => l.received > 0);
  const setLine = (i: number, change: Partial<Draft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...change } : l)));

  return (
    <div className="page inv-order">
      <PageHeader
        title={
          <>
            Filament order{"\u00a0"}
            {order.id}{" "}
            <span className={draft ? "inv-noprint" : undefined}>
              <OrderBadge status={order.status} />
            </span>
          </>
        }
        icon="spool"
        actions={
          order.lines.length > 0 || lines.length > 0 ? (
            <>
              <a className="btn-sm" href={orderMail(orderTitle(shown), text)}>
                Email it
              </a>
              <button
                className="btn-sm"
                onClick={() =>
                  void navigator.clipboard.writeText(text).then(
                    () => setCopied("Copied."),
                    () => setCopied("The browser didn't allow copying."),
                  )
                }
              >
                Copy as text
              </button>
              <button className="btn-sm" onClick={() => window.print()}>
                Print or save as PDF
              </button>
            </>
          ) : undefined
        }
      >
        {stock && `For ${stock.name}. `}
        {order.ordered_at
          ? `Ordered ${localDate(order.ordered_at)}${order.ordered_by ? ` by ${order.ordered_by}` : ""}.`
          : `Drafted ${localDate(order.created_at)}${order.created_by ? ` by ${order.created_by}` : ""}.`}
        {order.received_at && order.status === "received" && ` Received ${localDate(order.received_at)}.`}
        <span role="status" className="inv-noprint">
          {" "}
          {copied}
        </span>
      </PageHeader>
      {error && <p className="login-error">{error}</p>}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await save();
            reload();
          });
        }}
      >
        <div className="access-form-row inv-order-head">
          {draft && <InputField className="inv-noprint" label="Supplier" value={supplier} onChange={setSupplier} maxLength={80} />}
          {shown.supplier && (
            <p className={draft ? "inv-print-only" : undefined}>
              Supplier: <strong>{shown.supplier}</strong>
            </p>
          )}
        </div>
        <table className="data-table cards inv-lines">
          <thead>
            <tr>
              <th>Filament</th>
              <th>Spools</th>
              <th>Price each ({inv.currency})</th>
              <th>Total</th>
              <th className="inv-noprint">Buy</th>
              {draft && <th className="inv-noprint" aria-label="Remove" />}
            </tr>
          </thead>
          <tbody>
            {shown.lines.map((l, i) => {
              const f = view.filaments.get(l.filament_id);
              return (
                <tr key={draft ? l.filament_id : l.id}>
                  <td className="cell-title">
                    <FilamentLabel
                      filament={f}
                      detail={[f?.brand, f && grams(f.net_g), f?.sku && `item ${f.sku}`].filter(Boolean).join(", ")}
                    />
                    {f?.url && <span className="inv-print-url">{f.url}</span>}
                  </td>
                  <td data-label="Spools">
                    {draft && (
                      <NumberInput
                        className="inv-noprint"
                        ariaLabel="Spools"
                        value={lines[i].spools}
                        onChange={(spools) => setLine(i, { spools })}
                        min={1}
                        max={1000}
                        whole
                        required
                      />
                    )}
                    <span className={draft ? "inv-print-only" : undefined}>
                      {l.spools}
                      {l.received > 0 && l.received < l.spools && <span className="hint"> ({l.received} here)</span>}
                    </span>
                  </td>
                  <td data-label={`Price each (${inv.currency})`}>
                    {draft && (
                      <NumberInput
                        className="inv-noprint"
                        ariaLabel={`Price each (${inv.currency})`}
                        value={lines[i].price}
                        onChange={(price) => setLine(i, { price })}
                        min={0}
                      />
                    )}
                    <span className={draft ? "inv-print-only" : undefined}>{l.price != null ? money(l.price, inv.currency) : "—"}</span>
                  </td>
                  <td data-label="Total">{l.price != null ? money(l.price * l.spools, inv.currency) : "—"}</td>
                  <td data-label="Buy" className="inv-noprint">
                    {f?.url ? (
                      <a href={f.url} target="_blank" rel="noreferrer">
                        Open shop page
                      </a>
                    ) : (
                      <span className="hint">No link yet</span>
                    )}
                  </td>
                  {draft && (
                    <td className="cell-actions inv-noprint">
                      <button type="button" className="btn-sm" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="inv-order-total">
          {spoolCount(shown.lines.reduce((s, l) => s + l.spools, 0))}
          {total > 0 && (
            <>
              , <strong>{money(total, inv.currency)}</strong>
            </>
          )}
          {unpriced > 0 && `${total > 0 ? " plus" : ","} ${noPrice(unpriced)}`}
        </p>
        {draft && (
          <SelectField
            className="inv-add-line inv-noprint"
            ariaLabel="Add a filament"
            placeholder="Add a filament…"
            value=""
            onChange={(filament_id) => setLines((ls) => [...ls, { filament_id, spools: 1, price: view.filaments.get(filament_id)?.price ?? null }])}
            options={filamentOptions(view.filaments.values()).filter((o) => !lines.some((l) => l.filament_id === o.id))}
          />
        )}
        <div className="inv-noprint">
          <InputField label="Note" value={note} onChange={setNote} rows={2} maxLength={1000} hint="Goes with the order: delivery address, who pays, account number." />
        </div>
        {note && <p className="inv-print-only">{note}</p>}
        <div className="inv-actions inv-noprint">
          {dirty && (
            <button className="btn-sm btn-accent" type="submit" disabled={busy}>
              Save changes
            </button>
          )}
          {draft && (
            <button type="button" className={`btn-sm${dirty ? "" : " btn-accent"}`} disabled={busy || lines.length === 0} onClick={() => void setStatus("ordered")}>
              I've ordered it
            </button>
          )}
          {order.status === "ordered" && (
            <button type="button" className="btn-sm btn-accent" aria-expanded={receiving} onClick={() => setReceiving(!receiving)}>
              It arrived
            </button>
          )}
          {order.status === "ordered" && some && (
            <ConfirmButton question="The rest isn't coming?" confirm="Close the order" disabled={busy} onConfirm={() => void setStatus("received")}>
              Close without the rest
            </ConfirmButton>
          )}
          {order.status === "ordered" && !some && (
            <button type="button" className="btn-sm" disabled={busy} onClick={() => void setStatus("draft")}>
              Back to draft
            </button>
          )}
          {order.status === "ordered" && !some && (
            <ConfirmButton question="Cancel this order?" confirm="Cancel the order" disabled={busy} onConfirm={() => void setStatus("cancelled")}>
              Cancel order
            </ConfirmButton>
          )}
          {order.status === "cancelled" && (
            <button type="button" className="btn-sm" disabled={busy} onClick={() => void setStatus("draft")}>
              Reopen as draft
            </button>
          )}
          {(draft || order.status === "cancelled") && (
            <ConfirmButton
              question="Delete it for good?"
              confirm="Delete"
              disabled={busy}
              onConfirm={() =>
                void act(async () => {
                  await apiJson(url, "DELETE");
                  view.reload();
                  navigate("/filament?tab=orders");
                })
              }
            >
              {draft ? "Delete draft" : "Delete"}
            </ConfirmButton>
          )}
        </div>
      </form>
      {receiving && <Receive order={order} lines={toCome} view={view} onDone={reload} />}
      <p className="hint inv-noprint">
        <Link to="/filament?tab=orders">All orders</Link>
      </p>
    </div>
  );
}

/** What arrived, all of it unless someone says less. */
function Receive({ order, lines, view, onDone }: { order: FilamentOrder; lines: OrderLine[]; view: InventoryView; onDone: () => void }) {
  const navigate = useNavigate();
  const [counts, setCounts] = useState<Record<number, number | null>>(() => Object.fromEntries(lines.map((l) => [l.id, l.spools - l.received])));
  const [labelled, setLabelled] = useState(false);
  const { busy, error, act } = useAct();
  const any = lines.some((l) => (counts[l.id] ?? 0) > 0);
  return (
    <form
      className="card access-form inv-panel inv-noprint"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const done = await apiJson<{ spool_ids: number[] }>(`/api/inventory/orders/${order.id}/receive`, "POST", {
            lines: lines.map((l) => ({ line_id: l.id, spools: counts[l.id] ?? 0, labelled })),
          });
          if (done.spool_ids.length > 0) navigate(`/filament/labels?ids=${done.spool_ids.join(",")}`);
          else onDone();
        });
      }}
    >
      <h3>What arrived?</h3>
      {lines.map((l) => (
        <div key={l.id} className="inv-count">
          <FilamentLabel filament={view.filaments.get(l.filament_id)} detail={`${l.spools - l.received} to come`} />
          <NumberInput ariaLabel="Spools that arrived" value={counts[l.id]} onChange={(n) => setCounts((c) => ({ ...c, [l.id]: n }))} min={0} max={l.spools - l.received} whole />
        </div>
      ))}
      <CheckField selected={labelled} onChange={setLabelled}>
        Number each spool and print labels
      </CheckField>
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || !any}>
          Put in stock
        </button>
      </span>
    </form>
  );
}
