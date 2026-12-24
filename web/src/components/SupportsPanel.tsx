import { useMemo } from "react";
import { baseCandidates, interfaceCandidates, type FilamentOption, type SupportMaterials } from "../supports";
import { CheckField, Choice, SelectField } from "./Choice";
import type { SupportCheck } from "./viewer/overhangs";

/** The Slice page's support settings (sent as overrides, plus the filaments they use). */
export interface SupportSettings {
  enabled: boolean;
  /** `support_type`; null = the process profile's. */
  type: string | null;
  /** `support_on_build_plate_only`; null = the profile's. */
  buildPlateOnly: boolean | null;
}

const TYPES = [
  { id: "normal(auto)", label: "Normal" },
  { id: "tree(auto)", label: "Tree" },
];

const filamentLabel = (name: string) => name.replace(/@.*$/, "").trim();

/**
 * Supports: on or off (on by default; libslic3r only adds them where the
 * parts need them), their style, and which filaments print them.
 */
export default function SupportsPanel({
  settings,
  onSettings,
  materials,
  onMaterials,
  part,
  filaments,
  profileType,
  profileBuildPlateOnly,
  loaded,
  multiMaterial,
  check,
  disabled,
}: {
  settings: SupportSettings;
  onSettings: (s: SupportSettings) => void;
  /** The choice in effect (the user's, else the default). */
  materials: SupportMaterials;
  onMaterials: (m: SupportMaterials) => void;
  /** The part's filament. */
  part: FilamentOption | undefined;
  /** Every filament the machine offers. */
  filaments: FilamentOption[];
  /** The process profile's values, shown when nothing is overridden. */
  profileType: string | undefined;
  profileBuildPlateOnly: boolean | undefined;
  /** Materials loaded on the printers in question ("PLA-S", ...). */
  loaded: Set<string>;
  /** Can those printers load more than one filament (an AMS)? */
  multiMaterial: boolean;
  /** What the viewer found on the plate (null: nothing loaded). */
  check: SupportCheck | null;
  disabled?: boolean;
}) {
  const interfaces = useMemo(() => (part ? interfaceCandidates(part, filaments, loaded) : []), [part, filaments, loaded]);
  const bases = useMemo(() => (part ? baseCandidates(part, filaments) : []), [part, filaments]);
  const type = settings.type ?? profileType ?? "normal(auto)";
  const buildPlateOnly = settings.buildPlateOnly ?? profileBuildPlateOnly ?? false;
  const needs = check && (check.overhangArea > 1 || check.floating > 0);

  const notLoaded = (name: string) => {
    const f = filaments.find((x) => x.name === name);
    return loaded.size > 0 && f?.tray_material && !loaded.has(f.tray_material.toUpperCase());
  };
  /** Its line in a list: what choosing it means, and whether it's there. */
  const detail = (name: string, about?: string) =>
    [about, notLoaded(name) ? "Not loaded" : null].filter(Boolean).join(" · ") || undefined;

  return (
    <div className="supports-panel">
      <div className="supports-title">Supports</div>
      <CheckField
        selected={settings.enabled}
        disabled={disabled}
        onChange={(enabled) => onSettings({ ...settings, enabled })}
      >
        Generate supports where needed
      </CheckField>

      {check && (
        <p className={`hint support-check ${needs && !settings.enabled ? "bad" : ""}`}>
          {!needs
            ? "The parts don't overhang: no supports will be generated."
            : `${describe(check)} ${
                settings.enabled
                  ? "Supports will hold them up."
                  : "Without supports they print in the air: turn supports on or turn the parts."
              }`}
        </p>
      )}

      {settings.enabled && (
        <>
          <div className="supports-row">
            <Choice
              label="Style"
              value={type}
              disabled={disabled}
              onChange={(id) => onSettings({ ...settings, type: id })}
              options={TYPES.some((t) => t.id === type) ? TYPES : [...TYPES, { id: type, label: type }]}
            />
            <CheckField
              selected={buildPlateOnly}
              disabled={disabled}
              onChange={(on) => onSettings({ ...settings, buildPlateOnly: on })}
            >
              Only from the plate
            </CheckField>
          </div>

          <SelectField
            label="Support material"
            value={materials.mode}
            disabled={disabled || interfaces.length === 0}
            onChange={(mode) =>
              onMaterials(
                mode === "same" || !part || interfaces.length === 0
                  ? { mode: "same" }
                  : { mode: "separate", interface: interfaces[0].name, base: part.name },
              )
            }
            options={[
              { id: "same", label: "Same as the part" },
              { id: "separate", label: "Separate material", detail: "A support filament where supports touch the part" },
            ]}
          />
          {interfaces.length === 0 && part && (
            <p className="hint">No support material suits {filamentLabel(part.name)}: supports print in the part's filament.</p>
          )}
          {!multiMaterial && materials.mode === "separate" && (
            <p className="hint warn">These printers report no AMS: a second filament means swapping spools by hand.</p>
          )}

          {materials.mode === "separate" && part && (
            <>
              <SelectField
                label="Interface (touches the part)"
                value={materials.interface}
                disabled={disabled}
                onChange={(name) => onMaterials({ ...materials, interface: name })}
                options={interfaces.map((f) => ({ id: f.name, label: filamentLabel(f.name), detail: detail(f.name) }))}
              />
              <SelectField
                label="Base (under the interface)"
                value={materials.base}
                disabled={disabled}
                onChange={(name) => onMaterials({ ...materials, base: name })}
                options={[
                  ...bases.map((f) => ({
                    id: f.name,
                    label: filamentLabel(f.name),
                    detail: detail(
                      f.name,
                      f.name === part.name ? "The part's filament" : "Changes filament on every support layer",
                    ),
                  })),
                  ...(bases.some((f) => f.name === materials.base)
                    ? []
                    : [{ id: materials.base, label: filamentLabel(materials.base) }]),
                ]}
              />
              {[...new Set([materials.interface, materials.base])].filter(notLoaded).map((name) => (
                <p key={name} className="hint warn">
                  {filamentLabel(name)} isn't loaded.
                </p>
              ))}
              <p className="hint">
                The interface peels off cleanly, and the filament changes only on the few layers where supports meet the
                part. A base in another filament changes it on every layer with supports: cheaper filament, but much
                longer prints.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}

function describe(check: SupportCheck): string {
  const parts: string[] = [];
  if (check.overhangArea > 1) parts.push(`${Math.round(check.overhangArea)} mm² of overhang`);
  if (check.floating > 0)
    parts.push(`${check.floating} ${check.floating === 1 ? "point" : "points"} that would start in mid-air`);
  return `The plate has ${parts.join(" and ")}.`;
}
