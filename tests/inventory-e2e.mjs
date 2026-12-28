#!/usr/bin/env node
// End-to-end test of the filament inventory (src/inventory.rs,
// src/inventory_api.rs): counting the shelf from the catalogue, a stock with
// its own manager, a new tagged spool taken off the shelf by itself, its
// readings, a numbered spool on a printer without trays used up by a print,
// what's low, and orders from draft to received.
//
//   node tests/inventory-e2e.mjs http://localhost:9339
//
// Needs a fresh server (it performs first-run setup). Exit code 0 iff all
// checks pass.
// e2e-env: ORCA_RESOURCES_DIR={ROOT}/tests/fixtures
import { BASE, check, Client, SoftAuthenticator, register, finish } from "./lib.mjs";
import { addVoron, bracketsProject, printerFree, until } from "./farm-lib.mjs";
import { startFakeBambuMqtt } from "./fake-bambu-mqtt.mjs";
import { startFakeMoonraker } from "./fake-moonraker/fake-moonraker.mjs";

console.log(`inventory e2e against ${BASE}`);

const json = (r) => JSON.stringify(r.json);
const owner = new Client();
let r = await register(owner, new SoftAuthenticator(), "/api/auth/setup/start", { username: "owner" }, "/api/auth/setup/finish", "k");
check(r.status === 200, "owner set up", json(r));

async function enrol(username) {
  const made = await owner.post("/api/users", { username, role: "user" });
  const token = made.json.invite_url.split("/invite/")[1];
  const client = new Client();
  const done = await register(client, new SoftAuthenticator(), `/api/auth/invite/${token}/start`, {}, `/api/auth/invite/${token}/finish`, "k");
  check(done.status === 200, `${username} enrols`, json(done));
  const users = (await owner.get("/api/users")).json;
  return { client, id: (users.users ?? users).find((u) => u.username === username)?.id };
}
const sam = await enrol("sam");
const member = (await enrol("member")).client;

const overview = async (who = owner) => (await who.get("/api/inventory")).json;
const levelOf = (o, stock, filament) => o.levels.find((l) => l.stock_id === stock && l.filament_id === filament);

// ---- stocks -----------------------------------------------------------------------
let inv = await overview();
check(inv.stocks.length === 1 && inv.stocks[0].is_default && inv.stocks[0].can_manage, "there is a main stock", JSON.stringify(inv.stocks));
const main = inv.stocks[0].id;

r = await sam.client.post("/api/inventory/stocks", { name: "Mine" });
check(r.status === 403, "a member can't add a stock", json(r));
r = await owner.post("/api/inventory/stocks", { name: "Sam's", manager_ids: [sam.id] });
check(r.status === 201, "the owner gives Sam a stock", json(r));
const own = r.json.id;
r = await owner.post("/api/inventory/stocks", { name: "Sam's" });
check(r.status === 409, "names are unique", json(r));

// ---- counting the shelf ------------------------------------------------------------
r = await owner.get("/api/inventory/catalog");
check(r.json.length === 3 && r.json.some((c) => c.color_name === "Jade White" && c.name === "PLA Basic"), "the catalogue names Bambu's colours", json(r));
r = await owner.put("/api/inventory/counts", {
  stock_id: main,
  counts: [
    { catalog: { filament_id: "GFA00", color: "#000000" }, unopened: 2 },
    { catalog: { filament_id: "GFG02", color: "#000000" }, unopened: 0 },
  ],
});
check(r.status === 200, "the owner counts two black PLA", json(r));
inv = await overview();
check(inv.filaments.length === 1 && inv.filaments[0].color_name === "Black", "only what there is gets on the list", JSON.stringify(inv.filaments));
const pla = inv.filaments[0].id;
check(levelOf(inv, main, pla)?.on_hand_g === 2000, "two spools are 2 kg", JSON.stringify(inv.levels));

const count = (stock_id, unopened) => ({ stock_id, counts: [{ filament_id: pla, unopened }] });
r = await member.put("/api/inventory/counts", count(main, 9));
check(r.status === 403, "someone else can't change it", json(r));
r = await sam.client.put("/api/inventory/counts", count(main, 9));
check(r.status === 403, "nor can the manager of another stock", json(r));
r = await sam.client.put("/api/inventory/counts", count(own, 3));
check(r.status === 200, "Sam counts their own", json(r));
r = await sam.client.put("/api/inventory/counts", count(own, -1));
check(r.status === 400, "a count isn't negative", json(r));
r = await sam.client.post("/api/inventory/move", { from: own, to: main, filament_id: pla, spools: 4 });
check(r.status === 409, "can't give away more than there is", json(r));
r = await sam.client.post("/api/inventory/move", { from: own, to: main, filament_id: pla, spools: 1 });
inv = await overview();
check(r.status === 200 && levelOf(inv, own, pla).unopened === 2 && levelOf(inv, main, pla).unopened === 3, "Sam gives one to the main stock", json(r));

r = await owner.patch(`/api/inventory/filaments/${pla}`, { price: 19.5, supplier: "Shop", url: "https://shop.example/black" });
check(r.status === 200 && r.json.price === 19.5, "a price and a link", json(r));
r = await owner.patch(`/api/inventory/filaments/${pla}`, { url: "javascript:alert(1)" });
check(r.status === 400, "a link is a web address", json(r));
inv = await overview(member);
check(!("price" in inv.filaments[0]) && inv.levels.length === 2, "everyone sees the levels, not the prices", JSON.stringify(inv.filaments));

// ---- a Bambu printer: tags say which spool is which ----------------------------------
const SERIAL = "00M00A000000000";
const TAG = "0123456789ABCDEF0123456789ABCDEF";
const tray = (remain) => ({ id: "0", tray_type: "PLA", tray_color: "000000FF", remain, tray_weight: "1000", tray_info_idx: "GFA00", tray_sub_brands: "PLA Basic", tray_uuid: TAG });
const generic = { id: "1", tray_type: "PETG", tray_color: "112233FF", remain: 0, tray_weight: "0", tray_info_idx: "GFG99", tray_sub_brands: "", tray_uuid: "0".repeat(32) };
const report = (...trays) => ({ gcode_state: "IDLE", nozzle_temper: 25, bed_temper: 25, ams: { tray_now: "255", ams: [{ id: "0", humidity: "3", tray: trays }] } });
const bambu = await startFakeBambuMqtt(SERIAL, report(tray(100), generic));
const klipper = await startFakeMoonraker({ printSeconds: 1.5 });
try {
  r = await owner.post("/api/printers", {
    name: "X1C",
    machine_profile: "Bambu Lab X1 Carbon",
    nozzle_diameter: "0.4",
    protocol: "bambu",
    address: bambu.address,
    serial_number: SERIAL,
    access_code: "12345678",
  });
  check(r.status === 201, "an X1C", json(r));
  const x1c = r.json.id;

  inv = await until(owner, "/api/inventory", (o) => o.levels.some((l) => l.open === 1));
  let l = levelOf(inv, main, pla);
  check(l.open === 1 && l.unopened === 2 && l.on_hand_g === 3000, "the new spool in it came off the shelf", JSON.stringify(l));
  const unknown = inv.unknown_trays.find((t) => t.slot === 1);
  check(inv.unknown_trays.length === 1 && unknown?.tagged === false && unknown.material === "PETG", "the tray without a tag is asked about", JSON.stringify(inv.unknown_trays));

  bambu.push(report(tray(80), generic));
  inv = await until(owner, "/api/inventory", (o) => levelOf(o, main, pla).on_hand_g === 2800);
  l = levelOf(inv, main, pla);
  check(l.on_hand_g === 2800 && l.used_g === 200, "its reading says what's used", JSON.stringify(l));

  // Saying what's in the other tray: for people who may change the printer.
  const petg = { printer_id: x1c, slot: 1, remaining_g: 400 };
  r = await member.post("/api/inventory/load", petg);
  check(r.status === 403, "a member can't say what's in a tray", json(r));
  r = await owner.post("/api/inventory/load", { ...petg, slot: 3 });
  check(r.status === 409, "an empty slot has no spool", json(r));
  r = await owner.post("/api/inventory/load", { ...petg, remaining_g: 5000 });
  check(r.status === 400, "nor 5 kg on it", json(r));
  r = await owner.post("/api/inventory/load", petg);
  check(r.status === 200 && r.json.remaining_g === 400 && r.json.printer_id === x1c, "the owner does", json(r));
  const petgSpool = r.json.id;
  r = await owner.get("/api/printers/status");
  const trays = r.json.find((s) => s.printer_id === x1c).ams[0].trays;
  check(trays[1].remain_g === 400 && trays[1].spool?.id === petgSpool && trays[0].spool, "the printer's trays say so", JSON.stringify(trays));
  check(!JSON.stringify(r.json).includes(TAG), "tags stay on the server");

  // Another colour in that tray: it isn't that spool any more.
  bambu.push(report(tray(80), { ...generic, tray_color: "445566FF" }));
  await until(owner, `/api/inventory/spools/${petgSpool}`, (s) => s.printer_id === null);
  r = await owner.get(`/api/inventory/spools/${petgSpool}`);
  check(r.json.printer_id === null && r.json.remaining_g === 400 && r.json.state === "open", "a swapped spool is out, with what it had", json(r));

  const tagged = (await owner.get("/api/inventory/spools?state=open")).json.find((s) => s.tagged);
  r = await owner.patch(`/api/inventory/spools/${tagged.id}`, { remaining_g: 500 });
  check(r.status === 409, "the printer says what's on a tagged spool", json(r));

  // ---- a printer without trays: a numbered spool and a print ------------------------
  const voron = await addVoron(owner, klipper);
  inv = await overview();
  check(inv.unknown_trays.some((t) => t.printer_id === voron && t.slot === 255), "its holder is asked about too", JSON.stringify(inv.unknown_trays));
  r = await sam.client.post("/api/inventory/receive", { stock_id: own, filament_id: pla, spools: 2, labelled: true });
  check(r.status === 200 && r.json.spool_ids.length === 2, "Sam numbers two new spools", json(r));
  const [mine] = r.json.spool_ids;
  r = await owner.post("/api/inventory/load", { printer_id: voron, spool_id: mine });
  check(r.status === 200 && r.json.state === "open" && r.json.slot === 255, "one goes on the Voron", json(r));

  r = await owner.form("/api/uploads", { file: [new Blob([bracketsProject()]), "Brackets.gcode.3mf"] });
  const job = r.json.id;
  r = await owner.post(`/api/jobs/${job}/print`, { printer_id: voron, plate: 1 });
  check(r.status === 201, "a print starts", json(r));
  await printerFree(owner, voron);
  await until(owner, `/api/inventory/spools/${mine}`, (s) => s.remaining_g < 1000);
  r = await owner.get(`/api/inventory/spools/${mine}`);
  check(r.json.remaining_g === 987.5, "it used 12.5 g of that spool", json(r));
  check(r.json.log[0].kind === "print" && r.json.log[0].grams === -12.5 && r.json.log[0].print_id, "the spool's log says which print", JSON.stringify(r.json.log));
  r = await member.get(`/api/inventory/spools/${mine}`);
  check(r.status === 200 && r.json.log[0].grams === -12.5 && !r.json.log[0].print_id, "others see the use, not whose print", JSON.stringify(r.json.log));
  r = await owner.get("/api/inventory/usage?days=7");
  check(r.json.entries.length === 2, "the week's use: a reading and a print", json(r));

  r = await sam.client.patch(`/api/inventory/spools/${mine}`, { remaining_g: 950, note: "Sam's" });
  check(r.status === 200 && r.json.remaining_g === 950, "Sam weighs it", json(r));
  r = await member.patch(`/api/inventory/spools/${mine}`, { gone: true });
  check(r.status === 403, "nobody else throws it away", json(r));
  r = await owner.post(`/api/inventory/spools/${mine}/unload`);
  check(r.status === 200 && r.json.printer_id === null, "off the printer", json(r));
  r = await sam.client.patch(`/api/inventory/spools/${mine}`, { gone: true });
  check(r.json.state === "empty", "used up", json(r));
  r = await owner.post("/api/inventory/load", { printer_id: voron, spool_id: mine });
  check(r.status === 409, "a used up spool isn't loaded", json(r));

  // ---- low, and orders -----------------------------------------------------------------
  r = await owner.put("/api/inventory/levels", { stock_id: main, filament_id: pla, min_spools: 4, target_spools: 3 });
  check(r.status === 400, "the target isn't under the minimum", json(r));
  r = await owner.put("/api/inventory/levels", { stock_id: main, filament_id: pla, min_spools: 4, target_spools: 6 });
  check(r.status === 200, "at least 4, up to 6", json(r));
  r = await owner.get("/api/inventory/alerts");
  check(r.json.low.length === 1 && r.json.low[0].order_spools === 4 && r.json.low[0].state === "low", "2.8 kg is low; 4 make it 6", json(r));
  check((await sam.client.get("/api/inventory/alerts")).json.low.every((x) => x.stock_id === own), "Sam only hears about their own");

  r = await owner.post("/api/inventory/orders/prepare", { stock_id: main });
  check(r.json.order_ids?.length === 1, "an order is prepared", json(r));
  const id = r.json.order_ids[0];
  r = await owner.post("/api/inventory/orders/prepare", { stock_id: main });
  check(r.json.order_ids.length === 0, "once", json(r));
  r = await owner.get(`/api/inventory/orders/${id}`);
  const line = r.json.lines[0];
  check(r.json.supplier === "Shop" && line.spools === 4 && line.price === 19.5 && r.json.status === "draft", "from the shop that has it", json(r));
  check((await sam.client.get(`/api/inventory/orders/${id}`)).status === 403, "orders are for the stock's managers");

  const arrive = (spools, labelled = false) => owner.post(`/api/inventory/orders/${id}/receive`, { lines: [{ line_id: line.id, spools, labelled }] });
  check((await arrive(1)).status === 409, "a draft can't arrive");
  r = await owner.patch(`/api/inventory/orders/${id}`, { status: "ordered" });
  check(r.json.status === "ordered" && r.json.ordered_by === "owner", "ordered", json(r));
  check((await owner.get("/api/inventory/alerts")).json.low.every((x) => x.stock_id !== main), "what's coming is enough");
  r = await owner.patch(`/api/inventory/orders/${id}`, { lines: [] });
  check(r.status === 409, "an order that's out doesn't change", json(r));
  check((await arrive(5)).status === 400, "no more than were ordered");
  r = await arrive(3);
  check(r.json.order?.status === "ordered" && r.json.order.lines[0].received === 3, "three arrive", json(r));
  r = await arrive(1, true);
  check(r.json.order?.status === "received" && r.json.spool_ids.length === 1, "then the last, with a number", json(r));
  l = levelOf(await overview(), main, pla);
  check(l.sealed === 6 && l.on_hand_g === 6800 && l.state === "ok" && l.on_order === 0, "all on the shelf", JSON.stringify(l));

  r = await owner.del(`/api/inventory/stocks/${own}`);
  check(r.status === 409, "a stock with spools stays", json(r));
  r = await owner.get("/api/audit?action=inventory.order.status");
  check((r.json.entries ?? r.json).length >= 1, "orders are in the audit log", json(r));
} finally {
  await Promise.all([bambu.close(), klipper.close?.()]);
}

finish();
