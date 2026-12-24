import { useState, useMemo } from "react";
import { Input, TextField } from "react-aria-components";
import { Chips } from "./Choice";
import SettingsBrowser from "./SettingsBrowser";
import type { SettingDef } from "./SettingInput";
import settingsSchema from "../data/settings-schema.json";
import { SLICER_DEFAULTS } from "../slicerDefaults";

interface Props {
  resolvedConfig: Record<string, string> | null;
  overrides: Record<string, string>;
  onChange: (overrides: Record<string, string>) => void;
  disabled?: boolean;
  processName?: string;
  filamentName?: string;
  /** Settings the Supports section has. */
  supportKeys: string[];
}

const schema = settingsSchema as SettingDef[];

/** The form opens at the end of the panel, often off screen. */
const showForm = (form: HTMLElement | null) => form?.scrollIntoView({ block: "nearest" });

export default function OverridesPanel({
  resolvedConfig,
  overrides,
  onChange,
  disabled,
  processName,
  filamentName,
  supportKeys,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveType, setSaveType] = useState<"process" | "filament">("process");
  const [saveMsg, setSaveMsg] = useState("");

  const settings = useMemo(() => schema.filter((s) => !supportKeys.includes(s.key)), [supportKeys]);
  const elsewhere = useMemo(
    () => ({
      settings: schema.filter((s) => supportKeys.includes(s.key)),
      note: "Support on/off, type, and filaments are under Supports above.",
    }),
    [supportKeys],
  );

  const defaults = useMemo(() => ({ ...SLICER_DEFAULTS, ...resolvedConfig }), [resolvedConfig]);

  const overrideCount = Object.keys(overrides).length;

  if (!resolvedConfig || disabled) return null;

  return (
    <div className="overrides-panel">
      <SettingsBrowser
        settings={settings}
        defaults={defaults}
        overrides={overrides}
        onChange={onChange}
        searchLabel="Search print settings"
        commonFirst
        elsewhere={elsewhere}
      />
      {overrideCount > 0 && (
        <div className="overrides-actions">
          <button
            className="btn-sm"
            onClick={() => onChange({})}
            type="button"
          >
            Reset changes
          </button>
          <button
            className="btn-sm"
            onClick={() => {
              setSaving(true);
              setSaveName("");
              setSaveType("process");
              setSaveMsg("");
            }}
            type="button"
          >
            Save as Profile
          </button>
        </div>
      )}
      {saving && (
        <div className="save-profile-form" ref={showForm}>
          <TextField className="text-field" aria-label="Profile name" value={saveName} onChange={setSaveName}>
            <Input placeholder="Profile name" />
          </TextField>
          <Chips
            ariaLabel="Kind of profile"
            value={saveType}
            onChange={(t) => setSaveType(t as "process" | "filament")}
            options={[
              { id: "process", label: "Process" },
              { id: "filament", label: "Filament" },
            ]}
          />
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button
              className="btn-sm"
              onClick={async () => {
                if (!saveName.trim()) return;
                const baseProfile =
                  saveType === "process" ? processName : filamentName;
                const res = await fetch("/api/custom-profiles", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    name: saveName,
                    profile_type: saveType,
                    base_profile: baseProfile || "",
                    overrides: JSON.stringify(overrides),
                  }),
                });
                if (res.ok) {
                  setSaveMsg("Saved");
                  setTimeout(() => setSaving(false), 1200);
                } else {
                  const data = await res.json().catch(() => ({}));
                  setSaveMsg(data.error || "Failed to save");
                }
              }}
            >
              Save
            </button>
            <button
              className="btn-sm"
              onClick={() => setSaving(false)}
            >
              Cancel
            </button>
          </div>
          {saveMsg && (
            <p
              className="hint"
              style={{
                color: saveMsg === "Saved" ? "var(--success)" : "var(--error)",
              }}
            >
              {saveMsg}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
