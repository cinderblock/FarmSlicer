// Account state for the whole app: who is logged in, whether first-run setup
// is needed, and helpers to log out / refresh after a 401.
import { createContext, useContext } from "react";

/** Site capabilities (src/permissions.rs `Cap`). */
export type SiteCap =
  | "users.view"
  | "users.manage"
  | "roles.manage"
  | "settings.manage"
  | "groups.manage_all"
  | "library.view_all"
  | "library.edit_all"
  | "printers.manage"
  | "printers.operate"
  | "certifications.grant"
  | "prints.approve"
  | "prints.approve_safety"
  | "prints.unrestricted"
  | "gcode.custom"
  | "feedback.triage"
  | "integrations.manage"
  | "labels.manage"
  | "inventory.manage"
  | "reports.view"
  | "audit.view";

/** Group capabilities (src/permissions.rs `GroupCap`), held in a group and below it. */
export type GroupCap =
  | "members"
  | "settings"
  | "subgroups"
  | "links"
  | "govern"
  | "library.view"
  | "library.edit"
  | "prints.approve"
  | "prints.control"
  | "prints.unrestricted"
  | "labels"
  | "folders"
  | "integrations";

export interface User {
  id: string;
  username: string;
  /** Site role id: "owner" | "admin" | "user" | a custom role's id. */
  role: string;
  /** The role's name ("Printer admin"); on the signed-in account. */
  role_name?: string;
  /** The signed-in account's site capabilities. */
  caps?: SiteCap[];
  suspended_at?: string | null;
  /** "guest": no passkey; signs in with one-time sign-in codes. */
  kind: "full" | "guest";
  /** Approved for access from outside the local network (passkey only). */
  remote_access: boolean;
  created_at: string;
  last_login: string | null;
}

export interface AuthStatus {
  setup_required: boolean;
  auth_disabled: boolean;
  authenticated: boolean;
  user: User | null;
  /** Groups offered on the sign-in page. */
  join_groups: { id: string; name: string; description: string }[];
  /** This request came from the internet: only passkey sign-in (approved
   *  accounts) and their invite links work. */
  remote: boolean;
  /** Signed in, but the session can't be used from here: why. */
  remote_refused: string | null;
  /** The session's account is suspended. */
  suspended?: boolean;
  /** Where this instance's source is (`{commit}` = this build's): source.ts. */
  source_url?: string;
}

export interface AuthContextValue {
  /** undefined while the first status request is in flight. */
  status: AuthStatus | undefined;
  /** True if the status request itself failed (server unreachable). */
  offline: boolean;
  user: User | null;
  /** Holds this site capability (src/permissions.rs). */
  can: (cap: SiteCap) => boolean;
  isGuest: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/** JSON POST/PUT helper that surfaces the server's {error} message. */
export async function apiJson<T = unknown>(
  url: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}
