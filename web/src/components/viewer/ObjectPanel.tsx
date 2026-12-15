// The models on the plate and what they're made of: each model's name,
// filament and settings, and its volumes (parts, modifiers, negative
// volumes, support enforcers and blockers) with theirs. Edits go through
// `onEdit`, which makes a new model (undoable) for every copy.

import { useId, useMemo, useState } from "react";
import settingsSchema from "../../data/settings-schema.json";
import type { SettingDef } from "../SettingInput";
import { makeVolume, objectBounds, VOLUME_SUBTYPE, type ModelObject, type Volume, type VolumeType } from "../../model/document";
import { meshBounds, multiply, translation, scaling, type Mat4 } from "../../model/mesh";
import { PRIMITIVES, primitive, type Primitive } from "../../model/primitives";
import { pieceCount, splitToParts } from "../../model/ops";
import { filamentColor, type PartShape } from "./part";
import { settingText, withSettingOverride } from "./objectSettings";

const schema = settingsSchema as SettingDef[];

/** Settings libslic3r takes per object (and, for modifiers, per region). */
const OBJECT_CATEGORIES = new Set(["Quality", "Walls", "Infill", "Speed", "Support", "Adhesion"]);
/** Print-wide settings in those categories: no use on one object. */
const PRINT_WIDE = new Set([
  "spiral_mode",
  "initial_layer_print_height",
  "initial_layer_line_width",
  "travel_speed",
  "initial_layer_speed",
  "initial_layer_infill_speed",
  "skirt_loops",
  "skirt_distance",
]);
const OBJECT_SETTINGS = schema.filter((s) => OBJECT_CATEGORIES.has(s.category) && !PRINT_WIDE.has(s.key));

const TYPE_LABEL: Record<VolumeType, string> = {
  part: "Part",
  modifier: "Modifier",
  negative: "Negative volume",
  enforcer: "Support enforcer",
  blocker: "Support blocker",
};

export interface ObjectPanelProps {
  /** Every model on the plates, with how many copies. */
  models: { shape: PartShape; copies: number }[];
  selected: PartShape | null;
  volumeId: string | null;
  colors: string[];
  filamentCount: number;
  settingDefaults: Record<string, string>;
  onSelect: (shape: PartShape) => void;
  onSelectVolume: (id: string | null) => void;
  onEdit: (shape: PartShape, label: string, change: (o: ModelObject) => ModelObject) => void;
  /** Each piece of the model as a model of its own. */
  onSplit: (shape: PartShape) => void;
  /** `other` joins `shape` (as they sit on the plate now). */
  onMerge: (shape: PartShape, other: PartShape) => void;
}

function FilamentPick({
  value,
  count,
  colors,
  allowDefault,
  onChange,
  label,
}: {
  value: number;
  count: number;
  colors: string[];
  allowDefault?: boolean;
  onChange: (n: number) => void;
  label: string;
}) {
  return (
    <span className="object-filament">
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}>
        {allowDefault && <option value={0}>Model's</option>}
        {Array.from({ length: Math.max(count, value) }, (_, i) => (
          <option key={i} value={i + 1}>
            {i + 1}
          </option>
        ))}
      </select>
      {value > 0 && <span className="filament-swatch" style={{ background: filamentColor(colors, value) }} aria-hidden />}
    </span>
  );
}

/** Browse object-eligible settings without creating overrides until edited. */
function SettingsList({ settings, inherited, onChange, scope }: {
  settings: Record<string, string>;
  inherited: Record<string, string>;
  onChange: (next: Record<string, string>, label: string) => void;
  scope: string;
}) {
  const [query, setQuery] = useState("");
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const id = useId();
  const categories = ["Quality", "Walls", "Infill", "Speed", "Support", "Adhesion"];
  const update = (key: string, value: string | undefined, label: string) => {
    onChange(withSettingOverride(settings, key, value), `${value === undefined ? "Unset" : "Set"} ${label}`);
  };
  const visible = OBJECT_SETTINGS.filter((s) => (!modifiedOnly || s.key in settings) &&
    `${s.label} ${s.key} ${s.category}`.toLowerCase().includes(query.trim().toLowerCase()));
  const unknown = Object.keys(settings).filter((key) => !OBJECT_SETTINGS.some((s) => s.key === key) &&
    key.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="object-settings-browser">
      <label className="object-settings-search">
        <input type="search" placeholder="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={`Search settings for ${scope}`} />
      </label>
      <label className="object-settings-filter"><input type="checkbox" checked={modifiedOnly} onChange={(e) => setModifiedOnly(e.target.checked)} /> Overrides only</label>
      <p className="object-settings-empty">Changes apply only to this {scope.startsWith("modifier ") ? "modifier" : "model"}. Unchanged settings inherit from {scope.startsWith("modifier ") ? "the model and job" : "the job"}.</p>
      {categories.map((category) => {
        const defs = visible.filter((s) => s.category === category);
        if (!defs.length) return null;
        const count = defs.filter((s) => s.key in settings).length;
        return <details className="object-settings-group" key={category} open={query.trim() ? true : undefined}>
          <summary>{category}<span>{count ? `${count} overridden` : `${defs.length} settings`}</span></summary>
          <div className="object-settings">
            {defs.map((def) => {
              const overridden = Object.prototype.hasOwnProperty.call(settings, def.key);
              const inheritedValue = settingText(inherited[def.key]);
              const value = overridden ? settings[def.key] : inheritedValue;
              const inputId = `${id}-${def.key}`;
              const label = def.label;
              return <div className={`object-setting${overridden ? " object-setting-overridden" : ""}`} key={def.key}>
                <div className="object-setting-heading">
                  <label htmlFor={inputId}>{label}{def.unit ? ` (${def.unit})` : ""}</label>
                  {overridden ? <button type="button" className="btn-sm btn-ghost object-setting-reset" aria-label={`Remove ${label} override from ${scope}`} title="Use inherited setting" onClick={() => update(def.key, undefined, label)}>Reset</button> : <span className="object-setting-category">Inherited</span>}
                </div>
                <div className="object-setting-control">
                  {def.type === "bool" ? <select id={inputId} value={value === "true" ? "1" : value === "false" ? "0" : value} onChange={(e) => update(def.key, e.target.value, label)}>
                    <option value="" disabled>Not available</option><option value="1">On</option><option value="0">Off</option>
                  </select> : def.type === "enum" ? <select id={inputId} value={value} onChange={(e) => update(def.key, e.target.value, label)}>
                    {(!value || !def.options?.includes(value)) && <option value={value} disabled>{value || "Not available"}</option>}
                    {def.options?.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select> : <input id={inputId} type="text" key={`${def.key}:${value}`} defaultValue={value} placeholder="Not available" onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={(e) => { if (e.target.value !== value && e.target.value.trim()) update(def.key, e.target.value.trim(), label); }} />}
                </div>
              </div>;
            })}
          </div>
        </details>;
      })}
      {unknown.length > 0 && <details className="object-settings-group"><summary>Other overrides <span>{unknown.length}</span></summary><div className="object-settings">
        {unknown.map((key) => <div className="object-setting" key={key}><div className="object-setting-heading"><label htmlFor={`${id}-${key}`}>{key}</label><button type="button" className="btn-sm btn-ghost" aria-label={`Remove ${key} override from ${scope}`} onClick={() => update(key, undefined, key)}>Reset</button></div><input id={`${id}-${key}`} type="text" key={`${key}:${settings[key]}`} defaultValue={settings[key]} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={(e) => { if (e.target.value !== settings[key]) update(key, e.target.value, key); }} /></div>)}
      </div></details>}
      {!visible.length && !unknown.length && <p className="object-settings-empty">No matching settings.</p>}
    </div>
  );
}

/** Numbers in a row that commit on Enter or blur. */
function Vec3Field({ label, value, onCommit }: { label: string; value: [number, number, number]; onCommit: (v: [number, number, number]) => void }) {
  return (
    <div className="placement-row">
      <span className="placement-label">{label}</span>
      {value.map((x, i) => (
        <input
          key={`${i}:${x.toFixed(2)}`}
          className="object-number"
          type="number"
          step="any"
          defaultValue={x.toFixed(2)}
          aria-label={`${label} ${"XYZ"[i]}`}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (!Number.isFinite(n) || Math.abs(n - x) < 1e-6) return;
            const next = [...value] as [number, number, number];
            next[i] = n;
            onCommit(next);
          }}
        />
      ))}
      <span className="placement-unit">mm</span>
    </div>
  );
}

function volumeBox(v: Volume) {
  const b = meshBounds(v.mesh, v.matrix);
  const center: [number, number, number] = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2) as [number, number, number];
  const size: [number, number, number] = [0, 1, 2].map((k) => b.max[k] - b.min[k]) as [number, number, number];
  return { center, size };
}

export default function ObjectPanel(props: ObjectPanelProps) {
  const { models, selected, volumeId, colors, filamentCount, settingDefaults, onSelect, onSelectVolume, onEdit, onSplit, onMerge } = props;
  const [addType, setAddType] = useState<VolumeType>("modifier");
  const [addShape, setAddShape] = useState<Primitive>("box");
  const object = selected?.object ?? null;
  const volume = object?.volumes.find((v) => v.id === volumeId) ?? null;
  const edit = (label: string, change: (o: ModelObject) => ModelObject) => selected && onEdit(selected, label, change);
  const editVolume = (label: string, change: (v: Volume) => Volume) =>
    volume && edit(label, (o) => ({ ...o, volumes: o.volumes.map((v) => (v.id === volume.id ? change(v) : v)) }));
  const partCount = useMemo(() => object?.volumes.filter((v) => v.type === "part").length ?? 0, [object]);
  const pieces = useMemo(() => (object ? pieceCount(object) : 0), [object]);

  return (
    <div className="object-panel">
      {models.length > 0 && <div className="object-panel-heading"><span>{models.length} {models.length === 1 ? "model" : "models"}</span></div>}
      {models.length === 0 && <p className="object-settings-empty">Add a model to edit its settings here.</p>}
      {models.length > 0 && (
        <>
          <ul className="object-list" aria-label="Models on the plate" tabIndex={0}>
            {models.map(({ shape, copies }) => (
              <li key={shape.object.id} className={shape === selected ? "selected" : ""}>
                <button className="object-name" onClick={() => onSelect(shape)} title={shape.name}>
                  {shape.name}
                  {copies > 1 && <span className="plate-count">×{copies}</span>}
                </button>
                <FilamentPick
                  value={shape.object.extruder}
                  count={filamentCount}
                  colors={colors}
                  label={`${shape.name}'s filament`}
                  onChange={(n) => onEdit(shape, `Filament ${n}`, (o) => ({ ...o, extruder: n }))}
                />
              </li>
            ))}
          </ul>

          {!object && <p className="object-settings-empty">Select a model to edit its settings.</p>}

          {object && (
            <div className="object-detail">
              <section className="object-settings-section" aria-label={`Settings for ${object.name}`}>
                <div className="object-settings-heading">
                  <div>
                    <div className="object-settings-title">Model settings</div>
                    <div className="object-settings-scope" title={object.name}>{object.name}</div>
                  </div>
                  <span className="object-settings-count">
                    {Object.keys(object.settings).length} {Object.keys(object.settings).length === 1 ? "override" : "overrides"}
                  </span>
                </div>
                <SettingsList scope={`model ${object.name}`} settings={object.settings} inherited={settingDefaults} onChange={(settings, label) => edit(label, (o) => ({ ...o, settings }))} />
              </section>
              <label className="object-rename">
                <span>Name</span>
                <input
                  key={object.id}
                  defaultValue={object.name}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== object.name) edit("Rename", (o) => ({ ...o, name }));
                  }}
                />
              </label>

              <div className="object-add">
                <button
                  className="btn-sm"
                  disabled={pieces <= 1}
                  onClick={() => selected && onSplit(selected)}
                  title={pieces > 1 ? `Make each of its ${pieces} pieces a model of its own` : "The model is in one piece"}
                >
                  Split to models
                </button>
                <button
                  className="btn-sm"
                  disabled={pieces <= partCount}
                  onClick={() => edit("Split to parts", splitToParts)}
                  title="Make each piece a part of this model (each can take its own filament)"
                >
                  Split to parts
                </button>
                {models.length > 1 && (
                  <select
                    value=""
                    aria-label="Merge another model into this one"
                    onChange={(e) => {
                      const other = models.find((m) => m.shape.object.id === e.target.value);
                      if (other && selected) onMerge(selected, other.shape);
                    }}
                  >
                    <option value="">Merge with…</option>
                    {models
                      .filter((m) => m.shape !== selected)
                      .map((m) => (
                        <option key={m.shape.object.id} value={m.shape.object.id}>
                          {m.shape.name}
                        </option>
                      ))}
                  </select>
                )}
              </div>

              <div className="object-section-title">Parts</div>
              <ul className="volume-list">
                {object.volumes.map((v) => (
                  <li key={v.id} className={`${v.id === volumeId ? "selected" : ""} volume-${v.type}`}>
                    <button className="object-name" onClick={() => onSelectVolume(v.id === volumeId ? null : v.id)}>
                      {v.name || TYPE_LABEL[v.type]}
                      <span className="volume-type">{TYPE_LABEL[v.type]}</span>
                    </button>
                    {(v.type === "part" || v.type === "modifier") && (
                      <FilamentPick
                        value={v.extruder}
                        count={filamentCount}
                        colors={colors}
                        allowDefault
                        label={`${v.name}'s filament`}
                        onChange={(n) =>
                          edit(n ? `Filament ${n}` : "Model's filament", (o) => ({
                            ...o,
                            volumes: o.volumes.map((x) => (x.id === v.id ? { ...x, extruder: n } : x)),
                          }))
                        }
                      />
                    )}
                    <button
                      className="btn-sm btn-ghost"
                      disabled={v.type === "part" && partCount <= 1}
                      title={v.type === "part" && partCount <= 1 ? "A model needs a part" : `Delete ${v.name || TYPE_LABEL[v.type]}`}
                      onClick={() => {
                        if (v.id === volumeId) onSelectVolume(null);
                        edit("Delete part", (o) => ({ ...o, volumes: o.volumes.filter((x) => x.id !== v.id) }));
                      }}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>

              <div className="object-add">
                <select value={addType} onChange={(e) => setAddType(e.target.value as VolumeType)} aria-label="What to add">
                  {(Object.keys(VOLUME_SUBTYPE) as VolumeType[]).map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABEL[t]}
                    </option>
                  ))}
                </select>
                <select value={addShape} onChange={(e) => setAddShape(e.target.value as Primitive)} aria-label="Its shape">
                  {PRIMITIVES.map((p) => (
                    <option key={p.kind} value={p.kind}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button
                  className="btn-sm"
                  onClick={() =>
                    edit(`Add ${TYPE_LABEL[addType].toLowerCase()}`, (o) => {
                      const b = objectBounds(o);
                      const size = [0, 1, 2].map((k) => Math.max(1, (b.max[k] - b.min[k]) / 2)) as [number, number, number];
                      const center = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
                      const v = makeVolume(primitive(addShape, size), {
                        name: `${TYPE_LABEL[addType]} ${o.volumes.filter((x) => x.type === addType).length + 1}`,
                        type: addType,
                        matrix: translation(center[0], center[1], center[2]),
                      });
                      return { ...o, volumes: [...o.volumes, v] };
                    })
                  }
                >
                  Add
                </button>
              </div>

              {volume && (
                <div className="object-volume">
                  <div className="object-section-title">{volume.name || TYPE_LABEL[volume.type]}</div>
                  <label className="object-rename">
                    <span>Type</span>
                    <select
                      value={volume.type}
                      disabled={volume.type === "part" && partCount <= 1}
                      onChange={(e) => editVolume("Change type", (v) => ({ ...v, type: e.target.value as VolumeType }))}
                    >
                      {(Object.keys(VOLUME_SUBTYPE) as VolumeType[]).map((t) => (
                        <option key={t} value={t}>
                          {TYPE_LABEL[t]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(() => {
                    const { center, size } = volumeBox(volume);
                    const move = (to: [number, number, number]) =>
                      editVolume("Move part", (v) => ({
                        ...v,
                        matrix: multiply(translation(to[0] - center[0], to[1] - center[1], to[2] - center[2]), v.matrix),
                      }));
                    const resize = (to: [number, number, number]) =>
                      editVolume("Resize part", (v) => {
                        const k = to.map((x, i) => (size[i] > 0 && x > 0 ? x / size[i] : 1));
                        // Scale about the volume's centre, along the model's axes.
                        const about: Mat4 = multiply(
                          translation(center[0], center[1], center[2]),
                          multiply(scaling(k[0], k[1], k[2]), translation(-center[0], -center[1], -center[2])),
                        );
                        return { ...v, matrix: multiply(about, v.matrix) };
                      });
                    return (
                      <>
                        <Vec3Field label="Centre" value={center} onCommit={move} />
                        <Vec3Field label="Size" value={size} onCommit={resize} />
                      </>
                    );
                  })()}
                  {volume.type === "modifier" && (
                    <section className="object-settings-section" aria-label={`Settings for modifier ${volume.name}`}>
                      <div className="object-settings-title">Modifier settings</div>
                      <SettingsList scope={`modifier ${volume.name}`} settings={volume.settings} inherited={{ ...settingDefaults, ...object.settings }} onChange={(settings, label) => editVolume(label, (v) => ({ ...v, settings }))} />
                    </section>
                  )}
                </div>
              )}

            </div>
          )}
        </>
      )}
    </div>
  );
}
