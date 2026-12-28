// Refill orders: what should be ordered, and the orders there are.
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { apiJson } from "../../auth";
import { localDate, useJson } from "../../api";
import { grams, lasts, money, noPrice, orderTotal, spoolCount, type FilamentOrder, type LowRow, type OrderStatus } from "../../inventory";
import { ActionMenu } from "../Choice";
import { EmptyState } from "../PageHeader";
import { useAct, type InventoryView } from "./hooks";
import { FilamentLabel } from "./shared";

const STATUS: Record<OrderStatus, [string, string]> = {
  draft: ["Draft", "status-queued"],
  ordered: ["Ordered", "status-slicing"],
  received: ["Received", "status-done"],
  cancelled: ["Cancelled", "status-queued"],
};

export function OrderBadge({ status }: { status: OrderStatus }) {
  const [label, tone] = STATUS[status];
  return <span className={`status-badge ${tone}`}>{label}</span>;
}

export default function OrdersTab({ view }: { view: InventoryView }) {
  const navigate = useNavigate();
  const [rev, setRev] = useState(0);
  const orders = useJson<FilamentOrder[]>("/api/inventory/orders", rev);
  const low = useJson<{ low: LowRow[] }>("/api/inventory/alerts", rev).data?.low ?? [];
  const { busy, error, act } = useAct();
  const inv = view.inv!;
  const mine = inv.stocks.filter((s) => s.can_manage);
  const several = inv.stocks.length > 1;
  const todo = low.filter((r) => r.draft === null);

  const prepare = () =>
    act(async () => {
      const made: number[] = [];
      for (const stock_id of new Set(todo.map((r) => r.stock_id)))
        made.push(...(await apiJson<{ order_ids: number[] }>("/api/inventory/orders/prepare", "POST", { stock_id })).order_ids);
      if (made.length === 1) navigate(`/filament/orders/${made[0]}`);
      setRev((r) => r + 1);
      view.reload();
    });
  const blank = (stock_id: string) =>
    act(async () => {
      const o = await apiJson<FilamentOrder>("/api/inventory/orders", "POST", { stock_id, lines: [] });
      navigate(`/filament/orders/${o.id}`);
    });

  return (
    <>
      {error && <p className="login-error">{error}</p>}
      {todo.length > 0 && (
        <section className="card inv-panel" aria-label="Running low">
          <h3>Running low</h3>
          <ul className="inv-low-list">
            {todo.map((r) => (
              <li key={`${r.stock_id}|${r.filament_id}`}>
                <FilamentLabel
                  filament={view.filaments.get(r.filament_id)}
                  detail={[
                    several && r.stock,
                    r.on_hand_g > 0 ? `${grams(r.on_hand_g)} left` : "None left",
                    r.on_hand_g > 0 && r.days_left !== null && `lasts ${lasts(r.days_left)}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                />
                <span>order {spoolCount(r.order_spools)}</span>
              </li>
            ))}
          </ul>
          <span className="role-editor-actions">
            <button className="btn-sm btn-accent" disabled={busy} onClick={() => void prepare()}>
              Prepare an order
            </button>
            <span className="hint">Makes a draft per supplier. Nothing is bought until you do it.</span>
          </span>
        </section>
      )}

      <div className="list-toolbar inv-toolbar">
        <h3>Orders</h3>
        <span className="inv-toolbar-actions">
          {mine.length === 1 ? (
            <button className="btn-sm" disabled={busy} onClick={() => void blank(mine[0].id)}>
              New order
            </button>
          ) : (
            <ActionMenu label="New order" options={mine.map((s) => ({ id: s.id, label: `For ${s.name}` }))} onAction={(id) => void blank(id)} />
          )}
        </span>
      </div>
      {orders.error && <p className="login-error">{orders.error}</p>}
      {orders.data?.length === 0 && (
        <EmptyState icon="spool" title="No orders yet">
          {todo.length > 0 ? "Prepare one from what's running low." : "Nothing is running low."}
        </EmptyState>
      )}
      {orders.data && orders.data.length > 0 && (
        <table className="data-table cards">
          <thead>
            <tr>
              <th>Order</th>
              {several && <th>Stock</th>}
              <th>Spools</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {orders.data.map((o) => {
              const { total, unpriced } = orderTotal(o);
              return (
                <tr key={o.id}>
                  <td className="cell-title">
                    <Link to={`/filament/orders/${o.id}`}>
                      Order {o.id}
                      {o.supplier && `, ${o.supplier}`}
                    </Link>
                  </td>
                  {several && <td data-label="Stock">{inv.stocks.find((s) => s.id === o.stock_id)?.name}</td>}
                  <td data-label="Spools">{o.lines.reduce((s, l) => s + l.spools, 0)}</td>
                  <td data-label="Total">
                    <span className="inv-stack">
                      <span>{total > 0 ? money(total, inv.currency) : "—"}</span>
                      {unpriced > 0 && <span className="hint">{total > 0 ? `plus ${noPrice(unpriced)}` : "No prices yet"}</span>}
                    </span>
                  </td>
                  <td data-label="Status">
                    <OrderBadge status={o.status} /> <span className="hint">{localDate(o.received_at ?? o.ordered_at ?? o.created_at)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}
