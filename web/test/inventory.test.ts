// What the filament pages work out (src/inventory.ts).
import { describe, expect, test } from "bun:test";
import {
  countLines,
  filamentName,
  grams,
  lasts,
  lowKeys,
  matches,
  news,
  niceMax,
  orderMail,
  orderText,
  usageBins,
  usageByFilament,
  type CatalogEntry,
  type Filament,
  type FilamentOrder,
  type LogEntry,
  type LowRow,
} from "../src/inventory";

const filament = (over: Partial<Filament> = {}): Filament => ({
  id: "f1",
  brand: "Acme",
  name: "PLA Basic",
  material: "PLA",
  color_name: "Black",
  color: "#000000",
  filament_id: "GFA00",
  net_g: 1000,
  supplier: "Shop",
  url: "https://shop.example/black",
  sku: "10101",
  price: 19.5,
  reorder: true,
  archived: false,
  ...over,
});

test("weights", () => {
  expect([0, 4.26, 12, 999.4, 999.6, 1000, 2450, 12_300, -35].map(grams)).toEqual([
    "0 g",
    "4.3 g",
    "12 g",
    "999 g",
    "1 kg",
    "1 kg",
    "2.5 kg",
    "12 kg",
    "−35 g",
  ]);
});

test("how long it lasts", () => {
  expect([null, 0.4, 1, 9.6, 35, 200, 5000].map(lasts)).toEqual([
    "",
    "less than a day",
    "about 1 day",
    "about 10 days",
    "about 5 weeks",
    "about 7 months",
    "over 2 years",
  ]);
});

test("names and search", () => {
  expect(filamentName(filament())).toBe("PLA Basic, Black");
  expect(filamentName(filament({ color_name: "", color: "#112233" }))).toBe("PLA Basic, #112233");
  expect(filamentName(undefined)).toBe("Unknown filament");
  expect(matches(filament(), "black pla")).toBe(true);
  expect(matches(filament(), "black petg")).toBe(false);
});

test("counting: ours first, then the catalogue's other colours", () => {
  const entry = (name: string, filament_id: string, color: string, color_name: string): CatalogEntry => ({
    brand: "Acme",
    name,
    filament_id,
    color,
    color_name,
    material: "x",
    code: "",
  });
  const lines = countLines(
    [filament(), filament({ id: "old", color: "#FFFFFF", color_name: "White", archived: true })],
    [entry("ABS", "GFB00", "#000000", "Black"), entry("PLA Basic", "GFA00", "#000000", "Black"), entry("PLA Basic", "GFA00", "#0000ff", "Azure")],
  );
  expect(lines.map((l) => [l.name, l.ours, l.rows.map((r) => r.color_name)])).toEqual([
    ["Acme PLA Basic", true, ["Azure", "Black"]],
    ["Acme ABS", false, ["Black"]],
  ]);
  expect(lines[0].rows[1].filament?.id).toBe("f1");
});

describe("use", () => {
  const now = new Date(2026, 5, 10, 15, 0);
  const utc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
  const entry = (at: Date, g: number, filament_id: string | null = "f1") => ({ at: utc(at), grams: -g, filament_id }) as LogEntry;

  test("by local day, today last", () => {
    const entries = [
      entry(new Date(2026, 5, 10, 0, 5), 10),
      entry(new Date(2026, 5, 9, 23, 55), 20),
      entry(new Date(2026, 5, 4, 0, 0), 5),
      entry(new Date(2026, 5, 3, 23, 59), 100),
    ];
    const bins = usageBins(entries, 7, 1, now);
    expect(bins.map((b) => b.grams)).toEqual([5, 0, 0, 0, 0, 20, 10]);
    expect(bins[6].from).toEqual(new Date(2026, 5, 10));
  });

  test("by week", () => {
    const bins = usageBins([entry(new Date(2026, 5, 4, 12), 7), entry(new Date(2026, 5, 3, 12), 3)], 14, 7, now);
    expect(bins.map((b) => b.grams)).toEqual([3, 7]);
  });

  test("by filament, most first; corrections count", () => {
    expect(usageByFilament([entry(now, 10), entry(now, 50, "f2"), entry(now, -4), entry(now, 8, null)])).toEqual([
      { filament_id: "f2", grams: 50 },
      { filament_id: null, grams: 8 },
      { filament_id: "f1", grams: 6 },
    ]);
  });

  test("round axes", () => {
    expect([0, 3, 40, 180, 501, 2000].map(niceMax)).toEqual([100, 5, 50, 200, 1000, 2000]);
  });
});

test("an order as text", () => {
  const order: FilamentOrder = {
    id: 3,
    stock_id: "s",
    supplier: "Shop",
    status: "draft",
    note: "Deliver to the back door.",
    created_by: null,
    created_at: "",
    ordered_by: null,
    ordered_at: null,
    received_at: null,
    lines: [
      { id: 1, filament_id: "f1", spools: 2, received: 0, price: 19.5 },
      { id: 2, filament_id: "f2", spools: 1, received: 0, price: null },
    ],
  };
  const other = filament({ id: "f2", color_name: "White", url: "", sku: "", price: null, brand: "" });
  const text = orderText(order, new Map([["f1", filament()], ["f2", other]]), "$");
  expect(text).toBe(
    [
      "Supplier: Shop",
      "2 × PLA Basic, Black (Acme, 1 kg per spool, item 10101, $19.50 each)\n    https://shop.example/black\n1 × PLA Basic, White (1 kg per spool)",
      "Total: 3 spools, $39.00 plus 1 filament with no price",
      "Deliver to the back door.",
    ].join("\n\n"),
  );
  expect(orderText(order, new Map(), "$", "Main stock")).toStartWith("For Main stock\nSupplier: Shop\n\n");
  expect(orderMail("A & B", "1\n2")).toBe("mailto:?subject=A%20%26%20B&body=1%0D%0A2");
});

test("a hidden banner comes back for something new", () => {
  const row = (filament_id: string, state: LowRow["state"], draft: number | null = null) =>
    ({ stock_id: "s", filament_id, state, draft }) as LowRow;
  const hidden = lowKeys([row("a", "low")]);
  expect(news([row("a", "low")], hidden)).toEqual([]);
  expect(news([row("a", "out")], hidden)).toHaveLength(1);
  expect(news([row("a", "low"), row("b", "low")], hidden).map((r) => r.filament_id)).toEqual(["b"]);
  // On a draft already: somebody is on it.
  expect(news([row("b", "low", 4)], [])).toEqual([]);
});
