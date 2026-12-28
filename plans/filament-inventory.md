# Filament inventory: stock, usage, and refill orders

## Goal

Know what filament there is without anybody keeping a spreadsheet. Everything the farm uses goes through its printers, so usage comes from the prints and from what the printers say about their spools. FarmSlicer shows stock levels, warns in the app when something runs low, and prepares the refill order for a person to place.

## Decisions already made (don't re-ask)

From the maintainer, 2026-12-28:

- **Several stocks.** A farm has a main stock, and people can have their own beside it. Everybody shares: any spool may go on any printer, and what's used comes off the stock that owns the spool. Stocks are generic and named in the app: no names in the repo.
- **Shelf stock both ways.** A count of unopened spools per filament and colour, or a numbered spool with a printed QR label. Both can be used for the same filament.
- **Orders both ways.** A draft per supplier with quantities, prices, and links, and the same draft as an email or PDF purchase request. Then *Ordered*, then *Received*, which puts the spools in stock. A person always places the order: FarmSlicer never buys.
- **Warning banners in the app** when stock is getting low.

## What the printers tell us

- Bambu trays with an RFID spool report `tray_uuid` (the spool's identity, the same from both sides of the spool), `remain` (whole percent), and `tray_weight`. So those spools can be recognised and followed with no work.
- A tray without a tag has `tray_uuid` all zeros. External spool holders report `remain: 0` even with a full spool (seen on the live farm), so **a reading counts only with a tag**.
- No other protocol reports trays. A printer without trays has one spool holder here: slot 255.
- OrcaSlicer's profiles ship Bambu's colour names and codes (`BBL/filament/filaments_color_codes.json`: `fila_id`, `fila_color` as `#RRGGBBAA`, `fila_color_name.en`, `fila_color_code`). They're in the image already.

## Design

### Data (`src/db/inventory.rs`)

- `filaments`: something one can buy: maker, name ("PLA Basic"), material, colour (name and hex), Bambu `filament_id`, grams per spool, supplier, link, item code, price per spool, `reorder` (off = never warn or suggest), archived.
- `filament_stocks`: name, one of them the default; `stock_managers` (accounts that run it), `stock_printers` (a printer's home stock).
- `stock_levels` per stock and filament: unopened spools that are only counted, the minimum and the target (in spools).
- `spools`: one row per spool that's known individually: opened ones, and labelled unopened ones. Its id is the number on the label. State `sealed`, `open`, `empty`; grams left; tag; where it is loaded, and where it last was.
- `spool_log`: every change, signed, in grams and in unopened spools. Kinds: `print`, `reading`, `weigh`, `receive`, `count`, `open`, `found` (first seen already opened), `discard`, `move`. **Usage is `print` + `reading`**: a reading that says less than the prints explain is filament used outside FarmSlicer, purged, or estimated wrong.
- `filament_orders` and `filament_order_lines`.

### Following spools (`src/inventory.rs`)

- A task listens to printer reports. A tagged spool never seen before gets a row. Its stock is the first that has an unopened one of that filament: the printer's home stock, then the default, then any other; that count goes down by one. With none unopened anywhere (or less than 90% left, so it wasn't new), it's added to the printer's home stock, and nothing is counted down.
- If the only unopened ones are labelled, FarmSlicer can't tell which number it is, so the tray is listed as needing an answer: this label, or none of them.
- Trays without a tag need someone to say which spool is in them. That answer holds until the tray empties or its material or colour changes. The same people who may change a printer's plate and nozzle may do it (`equipment::may_set`).
- When a print ends, each filament's grams come off the spool in its mapped slot: all of them if it finished, its progress share if it failed or was stopped, nothing if it never started. Hooked into `queue::print_ended`, which every end of a print goes through. One log row per print and filament, so it can't count twice.
- A tagged spool's reading corrects the ledger when they differ by more than 1.5% of the spool (readings are whole percents), and only when no FarmSlicer print is active on that printer, or a print would count twice.
- A spool unloaded with 2% or less left is marked empty.
- `AppState::printer_status` fills in `remain_g` for untagged trays from the spool someone said is there, so "not enough filament" warnings work for every spool.

### Running low

Pure, unit-tested (`inventory::level`), per stock and filament. On hand = unopened + what's left on opened ones.

- Rate: grams used in the last 60 days over the days covered (at least 14, so one big print isn't a trend).
- **Low** when on hand + on order is under the minimum, or would last less than the site's `stock_lead_days` (default 14) at that rate. **Out** when under 5% of a spool is left on hand.
- To order: up to the target if there is one, else the minimum plus `stock_cover_days` (default 45) of use.

### Who may

- Every signed-in account sees stock levels and spools: everybody shares.
- A stock's managers, and holders of the new capability `inventory.manage`, change it, see prices, and make orders. Only `inventory.manage` makes stocks and picks their managers; the list of filaments is shared by everybody who runs a stock.
- Banners go to those same people: the ones who can do something about it.

### Web

- `/filament` (Farm section): Stock, Spools, Usage, Orders, and Setup tabs. `/filament/spools/:id` is where a label's QR code goes. `/filament/orders/:id` is the order: links to buy, email, print or save as PDF.
- A banner on every page for those who can restock; hiding it lasts until something else runs low.
- Printer cards: a tray says which spool it holds, and asks when it doesn't know.

## Steps

- [x] 1. Tables, ledger, levels, and orders (`src/db/inventory.rs`, `src/inventory.rs`), unit tests
- [x] 2. Following spools: tray tags, readings, prints
- [x] 3. API (`src/inventory_api.rs`), `tests/inventory-e2e.mjs`
- [x] 4. Web: page, spool page, order page, labels, banner, tray assignment
- [x] 5. Docs, changelog, full checks, design and copy review (Gemini)
- [x] 6. Pushed to master 2026-12-28, with the maintainer's go-ahead (a push ships by itself)

## Findings

- An untagged tray's `remain: 0` also reached printer cards as "0 g": `bambu/status.rs` now reports no amount for a tray whose tag is all zeros.
- `tests/printers-e2e.mjs` fails on the build host with `write EPIPE` at line 326, with or without this branch (`ISSUES.md`); it passes in CI.
- Pictures of the pages with sample data were taken in a headless browser. On a LAN with real printers, the Printers page lists them under "Detected on Network": don't publish pictures of that page.

- The design review's points were taken, except renaming "Unopened spools" to "Unnumbered unopened spools": most people only count, and the form says when numbered spools are left out.

## Known limits

- A spool swapped for another in the middle of a print: the first is taken to have run out (or to have stopped at its last reading), and the rest comes off the second. Three spools in one print count as two.
- A printer's trays can't be weighed by hand while it reads their tags (409): the next reading would win. Once the spool is out, it can.
- A failed print's share goes by the printer's progress percentage, which is by time on Bambu printers, not by filament.
- Prints started outside FarmSlicer only count for tagged spools.

## Things not to do

- Don't place orders, and don't guess product links.
- Don't take a reading from an untagged tray: external holders say 0.
- Don't put anybody's name, or a farm's stocks, in the code or tests.
