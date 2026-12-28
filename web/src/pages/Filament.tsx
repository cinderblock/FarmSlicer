// /filament: what filament there is, what's used, and what to order
// (src/inventory_api.rs, plans/filament-inventory.md).
import { useSearchParams } from "react-router";
import OrdersTab from "../components/inventory/OrdersTab";
import SetupTab from "../components/inventory/SetupTab";
import { useInventory } from "../components/inventory/hooks";
import SpoolsTab from "../components/inventory/SpoolsTab";
import StockTab from "../components/inventory/StockTab";
import UsageTab from "../components/inventory/UsageTab";
import PageHeader, { Skeleton } from "../components/PageHeader";

export default function FilamentPage() {
  const view = useInventory();
  const [params, setParams] = useSearchParams();
  const { inv } = view;
  const manages = inv?.stocks.some((s) => s.can_manage);
  const tabs = [
    ["stock", "Stock"],
    ["spools", "Spools"],
    ["usage", "Usage"],
    ...(manages ? [["orders", "Orders"], ["setup", "Setup"]] : []),
  ];
  const asked = params.get("tab") ?? "stock";
  const tab = tabs.some(([id]) => id === asked) ? asked : "stock";
  const go = (id: string) => setParams(id === "stock" ? {} : { tab: id });

  return (
    <div className="page">
      <PageHeader title="Filament" icon="spool">
        What's on the shelf and in the printers. Prints take what they use off their spools.
      </PageHeader>
      {view.error && <p className="login-error">{view.error}</p>}
      {!inv && !view.error && <Skeleton kind="rows" />}
      {inv && (
        <>
          <div className="segmented inv-tabs" role="tablist" aria-label="Filament">
            {tabs.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => go(id)}>
                {label}
              </button>
            ))}
          </div>
          {tab === "stock" && <StockTab view={view} onOrders={() => go("orders")} />}
          {tab === "spools" && <SpoolsTab view={view} />}
          {tab === "usage" && <UsageTab view={view} />}
          {tab === "orders" && <OrdersTab view={view} />}
          {tab === "setup" && <SetupTab view={view} />}
        </>
      )}
    </div>
  );
}
