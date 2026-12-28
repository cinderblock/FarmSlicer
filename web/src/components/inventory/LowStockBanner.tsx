import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useJson } from "../../api";
import { filamentName, INVENTORY_CHANGED, lowKeys, news, type LowRow } from "../../inventory";

const POLL_MS = 5 * 60_000;
const HIDDEN_KEY = "farmslicer.lowStockHidden";

function hiddenKeys(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** Filament is running low, for the people who can order more. Hiding it
 *  lasts until something else runs low (or this runs out). */
export default function LowStockBanner() {
  const [rev, setRev] = useState(0);
  const [hidden, setHidden] = useState(hiddenKeys);
  useEffect(() => {
    const reload = () => setRev((r) => r + 1);
    const id = setInterval(reload, POLL_MS);
    window.addEventListener(INVENTORY_CHANGED, reload);
    return () => {
      clearInterval(id);
      window.removeEventListener(INVENTORY_CHANGED, reload);
    };
  }, []);
  const low = useJson<{ low: LowRow[] }>("/api/inventory/alerts", rev).data?.low ?? [];
  const shown = news(low, hidden);
  if (shown.length === 0) return null;

  const hide = () => {
    const keys = lowKeys(low);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys));
    setHidden(keys);
  };
  const several = new Set(shown.map((r) => r.stock_id)).size > 1;
  const names = shown.slice(0, 2).map((r) => `${filamentName(r)}${several ? ` (${r.stock})` : ""}`);
  const more = shown.length - names.length;
  return (
    <div className="update-banner low-stock-banner" role="status">
      <span>
        <strong>Filament is running low:</strong> {names.join("; ")}
        {more > 0 && `; and ${more} more`}.
      </span>
      <span className="banner-actions">
        <Link className="btn-sm" to="/filament?tab=orders">
          See what to order
        </Link>
        <button className="btn-sm btn-ghost" onClick={hide}>
          Hide for now
        </button>
      </span>
    </div>
  );
}
