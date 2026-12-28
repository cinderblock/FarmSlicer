// What the filament pages share besides components (shared.tsx).
import { useState } from "react";
import { errorText, useJson } from "../../api";
import { filamentName, inventoryChanged, type Filament, type Inventory } from "../../inventory";
import type { ChoiceOption } from "../Choice";

export interface InventoryView {
  inv: Inventory | undefined;
  error: string;
  filaments: Map<string, Filament>;
  reload: () => void;
}

export function useInventory(): InventoryView {
  const [rev, setRev] = useState(0);
  const { data, error } = useJson<Inventory>("/api/inventory", rev);
  return {
    inv: data,
    error,
    filaments: new Map((data?.filaments ?? []).map((f) => [f.id, f])),
    reload: () => {
      setRev((r) => r + 1);
      inventoryChanged();
    },
  };
}

/** Runs what a button does, one at a time, and keeps what went wrong. */
export function useAct() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, act };
}

export const filamentOptions = (filaments: Iterable<Filament>): ChoiceOption[] =>
  [...filaments]
    .filter((f) => !f.archived)
    .map((f) => ({ id: f.id, label: filamentName(f), color: f.color || undefined, detail: f.brand || undefined }))
    .sort((a, b) => a.label.localeCompare(b.label));
