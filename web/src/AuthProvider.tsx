// The account state's provider (the context and useAuth are in auth.ts).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AuthContext } from "./auth";
import type { AuthContextValue, AuthStatus, SiteCap } from "./auth";
import { forgetDevice } from "./notifications";

async function fetchStatus(): Promise<AuthStatus> {
  const res = await fetch("/api/auth/status", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as AuthStatus;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | undefined>(undefined);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchStatus());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  const logout = useCallback(async () => {
    // While still signed in: this device stops getting the account's notifications.
    await forgetDevice().catch(() => {});
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    await refresh();
  }, [refresh]);

  useEffect(() => {
    let live = true;
    fetchStatus().then(
      (s) => {
        if (!live) return;
        setStatus(s);
        setOffline(false);
      },
      () => {
        if (live) setOffline(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const user = status?.user ?? null;
    const caps = new Set(user?.caps ?? []);
    return {
      status,
      offline,
      user,
      can: (cap: SiteCap) => caps.has(cap),
      isGuest: user?.kind === "guest",
      refresh,
      logout,
    };
  }, [status, offline, refresh, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
