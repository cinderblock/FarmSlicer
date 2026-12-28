// Filament inventory (src/inventory_api.rs): its types, and what the pages
// work out from them. Pure, unit-tested (test/inventory.test.ts).

export interface Filament {
  id: string;
  brand: string;
  /** The product line: "PLA Basic". */
  name: string;
  material: string;
  color_name: string;
  /** #RRGGBB, or "". */
  color: string;
  /** Bambu's profile id ("GFA00"), or "". */
  filament_id: string;
  /** Grams on a full spool. */
  net_g: number;
  /** Prices and where to buy: only for people who run a stock. */
  supplier?: string;
  url?: string;
  sku?: string;
  price?: number | null;
  /** Off: never warned about or put on an order. */
  reorder: boolean;
  archived: boolean;
}

export interface Stock {
  id: string;
  name: string;
  is_default: boolean;
  managers: { id: string; username: string }[];
  /** Printers whose new spools come from this stock first. */
  printer_ids: string[];
  can_manage: boolean;
}

export interface Level {
  stock_id: string;
  filament_id: string;
  /** Unopened spools that are only counted. */
  unopened: number;
  /** Unopened spools with a number. */
  labelled: number;
  sealed: number;
  open: number;
  on_hand_g: number;
  on_order: number;
  min_spools: number | null;
  target_spools: number | null;
  used_g: number;
  per_day_g: number;
  days_left: number | null;
  state: "ok" | "low" | "out";
  order_spools: number;
}

export interface UnknownTray {
  printer_id: string;
  printer_name: string;
  slot: number;
  label: string;
  /** Missing when the printer can't say what it holds. */
  material?: string | null;
  name?: string | null;
  color?: string | null;
  filament_id?: string | null;
  tagged: boolean;
}

export interface Inventory {
  stocks: Stock[];
  filaments: Filament[];
  levels: Level[];
  unknown_trays: UnknownTray[];
  settings: { lead_days: number; cover_days: number };
  currency: string;
  can_manage_all: boolean;
  /** Who can run a stock; only for people who may pick them. */
  people?: { id: string; username: string }[];
}

export interface CatalogEntry {
  brand: string;
  filament_id: string;
  name: string;
  material: string;
  color_name: string;
  color: string;
  code: string;
}

export interface Spool {
  /** The number on its label. */
  id: number;
  filament_id: string;
  stock_id: string;
  state: "sealed" | "open" | "empty";
  net_g: number;
  remaining_g: number;
  tagged: boolean;
  printer_id: string | null;
  printer_name: string | null;
  slot: number | null;
  place: string;
  note: string;
  created_at: string;
  opened_at: string | null;
  emptied_at: string | null;
}

export interface LogEntry {
  id: number;
  at: string;
  kind: "print" | "reading" | "weigh" | "receive" | "count" | "open" | "found" | "discard" | "move";
  spool_id: number | null;
  filament_id: string | null;
  stock_id: string | null;
  /** What it changed: negative = less. */
  grams: number;
  spools: number;
  print_id: string | null;
  print_name: string | null;
  printer_name: string | null;
  by: string | null;
  note: string;
}

export interface LowRow {
  stock_id: string;
  stock: string;
  filament_id: string;
  name: string;
  color_name: string;
  color: string;
  state: "ok" | "low" | "out";
  on_hand_g: number;
  days_left: number | null;
  order_spools: number;
  /** The draft it's on already. */
  draft: number | null;
}

export type OrderStatus = "draft" | "ordered" | "received" | "cancelled";

export interface OrderLine {
  id: number;
  filament_id: string;
  spools: number;
  received: number;
  price: number | null;
}

export interface FilamentOrder {
  id: number;
  stock_id: string;
  supplier: string;
  status: OrderStatus;
  note: string;
  created_by: string | null;
  created_at: string;
  ordered_by: string | null;
  ordered_at: string | null;
  received_at: string | null;
  lines: OrderLine[];
}

/** Tells the banner that levels changed here. */
export const INVENTORY_CHANGED = "farmslicer:inventory";
export const inventoryChanged = () => window.dispatchEvent(new Event(INVENTORY_CHANGED));

/** The slot of a printer's only spool holder (src/inventory.rs `HOLDER`). */
export const HOLDER = 255;

/** "850 g", "2.4 kg". */
export function grams(g: number): string {
  const a = Math.abs(g);
  const sign = g < 0 ? "−" : "";
  if (a < 999.5) return `${sign}${a < 10 && a % 1 >= 0.05 ? a.toFixed(1) : Math.round(a)} g`;
  return `${sign}${a < 9950 ? (a / 1000).toFixed(1).replace(/\.0$/, "") : Math.round(a / 1000)} kg`;
}

/** "PLA Basic, Black". */
export function filamentName(f: Pick<Filament, "name" | "color_name" | "color"> | undefined): string {
  if (!f) return "Unknown filament";
  const color = f.color_name || f.color;
  return color ? `${f.name}, ${color}` : f.name;
}

export const spoolCount = (n: number) => `${n} spool${n === 1 ? "" : "s"}`;

/** "about 9 days", "about 5 weeks"; "" when it isn't used. */
export function lasts(days: number | null): string {
  if (days === null) return "";
  if (days < 1) return "less than a day";
  if (days < 21) return `about ${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  if (days < 90) return `about ${Math.round(days / 7)} weeks`;
  return days < 730 ? `about ${Math.round(days / 30.4)} months` : "over 2 years";
}

const RANK = { out: 0, low: 1, ok: 2 };

/** Where a spool is that's in no printer and has no place noted. */
export const nowhere = (s: Pick<Spool, "state">) => (s.state === "sealed" ? "On the shelf" : "Not in a printer");

/** What needs a look first, then by name. */
export function byUrgency(filaments: Map<string, Filament>) {
  const name = (l: Level) => filamentName(filaments.get(l.filament_id));
  return (a: Level, b: Level) => RANK[a.state] - RANK[b.state] || name(a).localeCompare(name(b));
}

/** Every word is somewhere in the filament's names. */
export function matches(f: Filament | undefined, query: string): boolean {
  const text = f ? `${f.brand} ${f.name} ${f.material} ${f.color_name} ${f.color} ${f.sku ?? ""}`.toLowerCase() : "";
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((w) => text.includes(w));
}

/** One colour to count: on our list already, or only in the catalogue. */
export interface CountRow {
  key: string;
  filament?: Filament;
  catalog?: CatalogEntry;
  color: string;
  color_name: string;
}

/** Everything one can count, by product line: ours, and the catalogue's
 *  other colours. Lines we have come first. */
export function countLines(filaments: Filament[], catalog: CatalogEntry[]): { name: string; ours: boolean; rows: CountRow[] }[] {
  const lines = new Map<string, { name: string; ours: boolean; rows: CountRow[] }>();
  const line = (brand: string, name: string) => {
    const title = [brand, name].filter(Boolean).join(" ");
    const made = lines.get(title) ?? { name: title, ours: false, rows: [] };
    lines.set(title, made);
    return made;
  };
  const known = new Set<string>();
  for (const f of filaments) {
    if (f.archived) continue;
    known.add(`${f.filament_id}|${f.color.toUpperCase()}`);
    const l = line(f.brand, f.name);
    l.ours = true;
    l.rows.push({ key: f.id, filament: f, color: f.color, color_name: f.color_name });
  }
  for (const c of catalog) {
    const key = `${c.filament_id}|${c.color.toUpperCase()}`;
    if (known.has(key)) continue;
    known.add(key);
    line(c.brand, c.name).rows.push({ key, catalog: c, color: c.color, color_name: c.color_name });
  }
  for (const l of lines.values()) l.rows.sort((a, b) => a.color_name.localeCompare(b.color_name));
  return [...lines.values()].sort((a, b) => Number(b.ours) - Number(a.ours) || a.name.localeCompare(b.name));
}

// -- Use over time ---------------------------------------------------------------

/** SQLite's UTC time as a Date. */
const at = (sqlite: string) => new Date(`${sqlite.replace(" ", "T")}Z`);

export interface UsageBin {
  /** The bin's first day, local. */
  from: Date;
  grams: number;
}

/** What was used in each of the last `days` days (in `step`-day bins),
 *  oldest first, by the viewer's own days. */
export function usageBins(entries: LogEntry[], days: number, step: number, now = new Date()): UsageBin[] {
  const n = Math.ceil(days / step);
  const start = (i: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - (n - i) * step);
  const bins = Array.from({ length: n }, (_, i) => ({ from: start(i), grams: 0 }));
  for (const e of entries) {
    const t = at(e.at);
    for (let i = n - 1; i >= 0; i--) {
      if (t < bins[i].from) continue;
      bins[i].grams -= e.grams;
      break;
    }
  }
  // A reading that found more than we thought gives some back.
  return bins.map((b) => ({ ...b, grams: Math.max(0, b.grams) }));
}

/** Grams used per filament (null = nobody said which spool), most first. */
export function usageByFilament(entries: LogEntry[]): { filament_id: string | null; grams: number }[] {
  const sums = new Map<string | null, number>();
  for (const e of entries) sums.set(e.filament_id, (sums.get(e.filament_id) ?? 0) - e.grams);
  return [...sums]
    .map(([filament_id, g]) => ({ filament_id, grams: g }))
    .filter((r) => r.grams >= 0.5)
    .sort((a, b) => b.grams - a.grams);
}

/** A round axis maximum at or above `v`: 1, 2, or 5 of a power of ten. */
export function niceMax(v: number): number {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((m) => m >= v) ?? v;
}

// -- Orders ------------------------------------------------------------------------

/** "1 filament with no price": what a total leaves out. */
export const noPrice = (n: number) => `${n} ${n === 1 ? "filament" : "filaments"} with no price`;

/** What an order costs, and how many of its lines have no price. */
export function orderTotal(order: { lines: Pick<OrderLine, "spools" | "price">[] }): { total: number; unpriced: number } {
  return {
    total: order.lines.reduce((s, l) => s + l.spools * (l.price ?? 0), 0),
    unpriced: order.lines.filter((l) => l.price == null).length,
  };
}

/** "$19.99", "€1,200.00". */
export const money = (n: number, currency: string) =>
  `${currency}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The order as plain text: to email, or to paste anywhere. `stock`: whose
 *  it is, where there are several. */
export function orderText(order: FilamentOrder, filaments: Map<string, Filament>, currency: string, stock?: string): string {
  const lines = order.lines.map((l) => {
    const f = filaments.get(l.filament_id);
    const details = [
      f?.brand,
      f && `${grams(f.net_g)} per spool`,
      f?.sku && `item ${f.sku}`,
      l.price != null && `${money(l.price, currency)} each`,
    ].filter(Boolean);
    return [`${l.spools} × ${filamentName(f)}${details.length ? ` (${details.join(", ")})` : ""}`, ...(f?.url ? [`    ${f.url}`] : [])].join("\n");
  });
  const { total, unpriced } = orderTotal(order);
  const spools = order.lines.reduce((s, l) => s + l.spools, 0);
  const cost = total > 0 ? `, ${money(total, currency)}${unpriced ? ` plus ${noPrice(unpriced)}` : ""}` : "";
  return [
    [stock && `For ${stock}`, order.supplier && `Supplier: ${order.supplier}`].filter(Boolean).join("\n"),
    lines.join("\n"),
    `Total: ${spoolCount(spools)}${cost}`,
    order.note,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const orderTitle = (o: Pick<FilamentOrder, "id" | "supplier">) => `Filament order ${o.id}${o.supplier ? `, ${o.supplier}` : ""}`;

export const orderMail = (subject: string, body: string) =>
  `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`;

/** The shop's address, for a link without a supplier's name. */
export function hostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

// -- The banner ----------------------------------------------------------------------

/** What tells one shortage from the next: hiding the banner hides these. */
export const lowKeys = (low: LowRow[]) => low.map((r) => `${r.stock_id}|${r.filament_id}|${r.state === "out" ? "out" : "low"}`);

/** What's low that wasn't when the banner was hidden, and isn't on a draft. */
export function news(low: LowRow[], hidden: string[]): LowRow[] {
  const keys = lowKeys(low);
  return low.filter((r, i) => r.draft === null && !hidden.includes(keys[i]));
}
