/** Display the scalar value used by the existing profile setting controls. */
export function settingText(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return String(value[0] ?? "");
  const text = String(value);
  if (text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return String(parsed[0] ?? "");
    } catch {
      // Leave non-JSON profile values intact.
    }
  }
  return text;
}

/** Set or remove just one override, without mutating the model's settings. */
export function withSettingOverride(settings: Record<string, string>, key: string, value: string | undefined): Record<string, string> {
  const next = { ...settings };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}
