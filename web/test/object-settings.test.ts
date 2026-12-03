import { describe, expect, test } from "bun:test";
import { settingText, withSettingOverride } from "../src/components/viewer/objectSettings";

describe("per-object settings", () => {
  test("renders inherited scalars and profile arrays without inventing values", () => {
    expect(settingText(undefined)).toBe("");
    expect(settingText(false)).toBe("false");
    expect(settingText(["0.2", "0.3"])).toBe("0.2");
    expect(settingText('["0.2", "0.3"]')).toBe("0.2");
    expect(settingText("[not JSON")).toBe("[not JSON");
  });

  test("sets and resets only the requested override without modifying the original", () => {
    const original = { wall_loops: "3", ironing_type: "top" };
    const changed = withSettingOverride(original, "ironing_type", "all solid layer");
    expect(changed).toEqual({ wall_loops: "3", ironing_type: "all solid layer" });
    expect(original.ironing_type).toBe("top");
    expect(withSettingOverride(changed, "ironing_type", undefined)).toEqual({ wall_loops: "3" });
    expect(changed.ironing_type).toBe("all solid layer");
  });
});
