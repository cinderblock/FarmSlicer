// /filament/spools/:id: one spool. Its label's QR code opens this page, so
// it's made for a phone at the printer: put it in, take it out, weigh it.
import { useState } from "react";
import { Link, useParams } from "react-router";
import { apiJson } from "../auth";
import { shortDateTime, useJson } from "../api";
import { Chips, Choice, SelectField } from "../components/Choice";
import { InputField, NumberInput } from "../components/FormFields";
import PageHeader, { Skeleton } from "../components/PageHeader";
import { filamentOptions, useAct, useInventory } from "../components/inventory/hooks";
import { ConfirmButton, FilamentLabel } from "../components/inventory/shared";
import { SpoolAmount } from "../components/inventory/SpoolsTab";
import { grams, HOLDER, nowhere, type LogEntry, type Spool } from "../inventory";
import { slotLabel, trayLayout, type Printer, type PrinterStatus } from "../printers";

type SpoolDetail = Spool & { log: LogEntry[]; can_manage: boolean };
type Panel = "load" | "weigh" | "edit" | null;

/** History shown until someone asks for all of it. */
const RECENT = 20;

const KIND: Record<LogEntry["kind"], string> = {
  print: "Printed",
  reading: "Read by the printer",
  weigh: "Set by hand",
  receive: "Added",
  count: "Counted",
  open: "Opened",
  found: "First seen",
  discard: "Used up or thrown away",
  move: "Moved",
};

export default function SpoolPage() {
  const { id } = useParams();
  const view = useInventory();
  const [rev, setRev] = useState(0);
  const { data: s, error: missing } = useJson<SpoolDetail>(`/api/inventory/spools/${id}`, rev);
  const [panel, setPanel] = useState<Panel>(null);
  const [all, setAll] = useState(false);
  const { busy, error, act } = useAct();
  const back = (
    <p className="hint">
      <Link to="/filament?tab=spools">All spools</Link>
    </p>
  );
  if (missing)
    return (
      <div className="page page-narrow">
        <PageHeader title={`Spool ${id}`} icon="spool" />
        <p className="login-error">{missing}</p>
        {back}
      </div>
    );
  if (!s || !view.inv)
    return (
      <div className="page page-narrow">
        <Skeleton kind="rows" />
      </div>
    );

  const f = view.filaments.get(s.filament_id);
  const stock = view.inv.stocks.find((x) => x.id === s.stock_id);
  const done = () => {
    setPanel(null);
    setRev((r) => r + 1);
    view.reload();
  };
  const patch = (body: object) =>
    act(async () => {
      await apiJson(`/api/inventory/spools/${s.id}`, "PATCH", body);
      done();
    });
  // The printer reads what's on a tagged spool.
  const read = s.tagged && s.slot !== null;
  const toggle = (p: Panel) => setPanel(panel === p ? null : p);

  return (
    <div className="page page-narrow">
      <PageHeader title={`Spool ${s.id}`} icon="spool" />
      <section className="card inv-spool">
        <FilamentLabel filament={f} />
        {s.state !== "open" && <span className="status-badge status-queued">{s.state === "empty" ? "Used up" : "Unopened"}</span>}
        {s.state !== "empty" && <SpoolAmount spool={s} />}
        <dl className="inv-facts">
          {view.inv.stocks.length > 1 && (
            <>
              <dt>Stock</dt>
              <dd>{stock?.name}</dd>
            </>
          )}
          <dt>Where</dt>
          <dd>{s.printer_name ? `In ${s.printer_name}` : s.place || nowhere(s)}</dd>
          {s.note && (
            <>
              <dt>Note</dt>
              <dd>{s.note}</dd>
            </>
          )}
        </dl>
        <div className="inv-actions">
          {s.printer_id ? (
            !s.tagged && (
              <button
                className="btn-sm btn-accent"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await apiJson(`/api/inventory/spools/${s.id}/unload`, "POST", {});
                    done();
                  })
                }
              >
                Take it out of {s.printer_name}
              </button>
            )
          ) : (
            s.state !== "empty" && (
              <button className={`btn-sm${panel === null ? " btn-accent" : ""}`} aria-expanded={panel === "load"} onClick={() => toggle("load")}>
                Put it in a printer
              </button>
            )
          )}
          {s.can_manage && !read && (
            <button className="btn-sm" aria-expanded={panel === "weigh"} onClick={() => toggle("weigh")}>
              {s.state === "empty" ? "It isn't empty" : "Weigh it"}
            </button>
          )}
          {s.can_manage && (
            <button className="btn-sm" aria-expanded={panel === "edit"} onClick={() => toggle("edit")}>
              Edit
            </button>
          )}
          <Link className="btn-sm" to={`/filament/labels?ids=${s.id}`}>
            Print label
          </Link>
          {s.can_manage && s.state !== "empty" && !read && (
            <ConfirmButton question="Take it out of stock?" confirm="It's used up" disabled={busy} onConfirm={() => void patch({ gone: true })}>
              Used up
            </ConfirmButton>
          )}
        </div>
        {read && <p className="hint">The printer reads this spool's RFID tag, so what's left on it updates by itself.</p>}
        {error && <p className="login-error">{error}</p>}
        {panel === "load" && <PutIn spool={s} onDone={done} onClose={() => setPanel(null)} />}
        {panel === "weigh" && (
          <Weigh spool={s} brand={f?.brand ?? ""} busy={busy} onSave={(g) => void patch({ remaining_g: g })} onClose={() => setPanel(null)} />
        )}
        {panel === "edit" && (
          <EditSpool
            spool={s}
            stocks={view.inv.stocks.map((x) => ({ id: x.id, label: x.name }))}
            filaments={filamentOptions(view.filaments.values())}
            busy={busy}
            onSave={(b) => void patch(b)}
            onClose={() => setPanel(null)}
          />
        )}
      </section>

      {s.log.length > 0 && (
        <>
          <h3>History</h3>
          <table className="data-table">
            <thead>
              <tr>
                <th>What</th>
                <th>Change</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {(all ? s.log : s.log.slice(0, RECENT)).map((e) => (
                <tr key={e.id}>
                  <td>
                    {KIND[e.kind]}
                    {e.print_id && e.print_name && (
                      <>
                        {" "}
                        <Link to={`/prints/${e.print_id}`}>{e.print_name}</Link>
                      </>
                    )}
                    {e.by && <span className="hint"> by {e.by}</span>}
                  </td>
                  <td>
                    {e.grams > 0 && "+"}
                    {grams(e.grams)}
                  </td>
                  <td>{shortDateTime(e.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!all && s.log.length > RECENT && (
            <button className="btn-sm" onClick={() => setAll(true)}>
              Show all {s.log.length}
            </button>
          )}
        </>
      )}
      {back}
    </div>
  );
}

/** Which printer, and which of its trays. */
function PutIn({ spool, onDone, onClose }: { spool: Spool; onDone: () => void; onClose: () => void }) {
  const printers = useJson<Printer[]>("/api/printers").data;
  const statuses = useJson<PrinterStatus[]>("/api/printers/status").data;
  const [printerId, setPrinterId] = useState("");
  const [slot, setSlot] = useState("");
  const { busy, error, act } = useAct();
  if (!printers || !statuses) return <p className="hint">Loading…</p>;
  const mine = printers.filter((p) => p.can_set_equipment);
  if (mine.length === 0) return <p className="hint">Only people who look after a printer can change what's loaded in it. Ask one of them.</p>;
  const status = statuses.find((x) => x.printer_id === printerId);
  const trays = trayLayout(status).flatMap((g) => g.trays);
  // One holder: nothing to choose.
  const only = trays.length === 0 ? String(HOLDER) : trays.length === 1 ? String(trays[0].slot) : "";
  const at = only || slot;
  return (
    <form
      className="access-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await apiJson("/api/inventory/load", "POST", { printer_id: printerId, slot: Number(at), spool_id: spool.id });
          onDone();
        });
      }}
    >
      <Choice
        label="Printer"
        value={printerId}
        onChange={(v) => {
          setPrinterId(v);
          setSlot("");
        }}
        options={mine.map((p) => ({ id: p.id, label: p.name }))}
        placeholder="Choose a printer"
      />
      {printerId && !only && (
        <SelectField
          label="Slot"
          value={slot}
          onChange={setSlot}
          placeholder="Choose a slot"
          options={trays.map((t) => ({
            id: String(t.slot),
            label: `${slotLabel(t)}: ${t.material ?? (t.unit === null ? "not set" : "empty")}`,
            color: t.color ?? undefined,
            disabled: t.unit !== null && !t.material,
          }))}
          hint="Load it into the printer first: an AMS slot it sees as empty can't be picked."
        />
      )}
      {error && <p className="login-error">{error}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || !printerId || !at}>
          Put in printer
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}

const emptyKey = (brand: string) => `farmslicer.emptySpool.${brand.toLowerCase()}`;

/** What's left: as grams of filament, or from a scale with the empty
 *  spool's weight taken off (remembered per brand in this browser). */
function Weigh({
  spool,
  brand,
  busy,
  onSave,
  onClose,
}: {
  spool: Spool;
  brand: string;
  busy: boolean;
  onSave: (g: number) => void;
  onClose: () => void;
}) {
  const [how, setHow] = useState("scale");
  const [left, setLeft] = useState<number | null>(null);
  const [scale, setScale] = useState<number | null>(null);
  const [empty, setEmpty] = useState<number | null>(() => Number(localStorage.getItem(emptyKey(brand))) || null);
  const result = how === "left" ? left : scale !== null && empty !== null ? scale - empty : null;
  const bad = result !== null && (result < 0 || result > spool.net_g * 1.2);
  return (
    <form
      className="access-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (result === null || bad) return;
        if (how === "scale" && empty !== null) localStorage.setItem(emptyKey(brand), String(empty));
        onSave(result);
      }}
    >
      <Chips
        ariaLabel="How"
        value={how}
        onChange={setHow}
        options={[
          { id: "scale", label: "On a scale" },
          { id: "left", label: "I know what's left" },
        ]}
      />
      {how === "left" ? (
        <NumberInput label="Filament left (g)" value={left} onChange={setLeft} min={0} required />
      ) : (
        <div className="access-form-row">
          <NumberInput label="Spool with filament (g)" value={scale} onChange={setScale} min={0} required />
          <NumberInput label="Empty spool (g)" value={empty} onChange={setEmpty} min={0} required hint={brand ? `Remembered for ${brand}` : undefined} />
        </div>
      )}
      {result !== null && <p className={bad ? "login-error" : "hint"}>{bad ? "That can't be right for this spool." : `${grams(result)} of filament left`}</p>}
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy || result === null || bad}>
          Save
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}

function EditSpool({
  spool,
  stocks,
  filaments,
  busy,
  onSave,
  onClose,
}: {
  spool: Spool;
  stocks: { id: string; label: string }[];
  filaments: { id: string; label: string }[];
  busy: boolean;
  onSave: (body: object) => void;
  onClose: () => void;
}) {
  const [stock, setStock] = useState(spool.stock_id);
  const [filament, setFilament] = useState(spool.filament_id);
  const [place, setPlace] = useState(spool.place);
  const [note, setNote] = useState(spool.note);
  return (
    <form
      className="access-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ stock_id: stock, filament_id: filament, place, note });
      }}
    >
      <div className="access-form-row">
        {stocks.length > 1 && <Choice label="Stock" value={stock} onChange={setStock} options={stocks} />}
        {!spool.tagged && <SelectField label="Filament" value={filament} onChange={setFilament} options={filaments} />}
      </div>
      <div className="access-form-row">
        {spool.printer_id === null && <InputField label="Where it's kept" value={place} onChange={setPlace} maxLength={80} placeholder="Dry box 2" />}
        <InputField label="Note" value={note} onChange={setNote} maxLength={300} />
      </div>
      <span className="role-editor-actions">
        <button className="btn-sm btn-accent" type="submit" disabled={busy}>
          Save
        </button>
        <button className="btn-sm" type="button" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}
