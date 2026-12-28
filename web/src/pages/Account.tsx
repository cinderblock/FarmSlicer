import { useState } from "react";
import { MySessions } from "../components/Sessions";
import { Link } from "react-router";
import { apiJson, useAuth } from "../auth";
import { localDate, useJson } from "../api";
import NotificationSettings from "../components/NotificationSettings";
import RecoveryCode from "../components/RecoveryCode";
import { UsageLines } from "../components/Quota";
import type { QuotaLine } from "../groups";
import { browserSupportsWebAuthn, defaultKeyName, registerPasskey } from "../passkeys";
import PageHeader from "../components/PageHeader";
import { roleName, useRoles } from "../roles";
import Icon from "../components/Icon";
import { useTheme, useViewerChoice } from "../theme";
import { modelContext } from "../webmcp";
import { InputField } from "../components/FormFields";

const webMcpAvailable = () => modelContext() !== undefined;

interface PasskeyInfo {
  id: string;
  name: string;
  created_at: string;
  last_used: string | null;
}

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used: string | null;
}

interface Me {
  groups: { group_id: string; path: string; role: string; status: string }[];
}

interface MyUsage {
  user: QuotaLine[];
  groups: { group_id: string; path: string; lines: QuotaLine[] }[];
}

/** The signed-in user's own settings: groups and limits, notifications, passkeys, recovery code, API keys. */
export default function AccountPage() {
  const [theme, setTheme] = useTheme();
  const [viewer, setViewer] = useViewerChoice();
  const { user, isGuest, refresh } = useAuth();
  const roles = useRoles().data?.roles;
  const [rev, setRev] = useState(0);
  const passkeys = useJson<PasskeyInfo[]>("/api/me/passkeys", rev).data ?? [];
  const keys = useJson<ApiKey[]>(isGuest ? null : "/api/me/api-keys", rev).data ?? [];
  const me = useJson<Me>("/api/me", rev).data;
  const usage = useJson<MyUsage>("/api/me/usage", rev).data;
  const load = async () => setRev((r) => r + 1);
  const [newKeyName, setNewKeyName] = useState("");
  const [passkeyError, setPasskeyError] = useState("");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [apiKeyName, setApiKeyName] = useState("");
  const [newApiKey, setNewApiKey] = useState<string | null>(null);
  const [apiKeyError, setApiKeyError] = useState("");

  const addPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasskeyError("");
    setPasskeyBusy(true);
    try {
      await registerPasskey("/api/me/passkeys/start", {}, "/api/me/passkeys/finish", newKeyName || defaultKeyName());
      setNewKeyName("");
      await load();
      // A guest who adds a passkey becomes a full account.
      if (isGuest) await refresh();
    } catch (err) {
      setPasskeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setPasskeyBusy(false);
    }
  };

  const renamePasskey = async (k: PasskeyInfo) => {
    const name = window.prompt("New name for this passkey:", k.name);
    if (!name || name === k.name) return;
    await apiJson(`/api/me/passkeys/${k.id}`, "PUT", { name });
    await load();
  };

  const removePasskey = async (k: PasskeyInfo) => {
    if (!window.confirm(`Remove passkey "${k.name}"? Make sure you can still sign in another way.`)) return;
    setPasskeyError("");
    try {
      await apiJson(`/api/me/passkeys/${k.id}`, "DELETE");
      await load();
    } catch (err) {
      setPasskeyError(err instanceof Error ? err.message : String(err));
    }
  };

  const regenerateRecovery = async () => {
    if (!window.confirm(`Generate a new ${isGuest ? "sign-in" : "recovery"} code? The previous one stops working.`)) return;
    const res = await apiJson<{ recovery_code: string }>("/api/me/recovery-code", "POST");
    setRecoveryCode(res.recovery_code);
  };

  const createApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiKeyError("");
    try {
      const data = await apiJson<{ key: string }>("/api/me/api-keys", "POST", { name: apiKeyName });
      setNewApiKey(data.key);
      setApiKeyName("");
      await load();
    } catch (err) {
      setApiKeyError(err instanceof Error ? err.message : String(err));
    }
  };

  const revokeApiKey = async (k: ApiKey) => {
    if (!window.confirm(`Revoke API key "${k.name}"?`)) return;
    await apiJson(`/api/me/api-keys/${k.id}`, "DELETE");
    await load();
  };

  return (
    <div className="page page-narrow">
      <PageHeader title="Account" icon="user">
        Signed in as <strong>{user?.username}</strong> ({isGuest ? "guest" : (user?.role_name ?? user?.role)}).
      </PageHeader>
      {!isGuest && (
        <p className="hint">
          {user?.remote_access
            ? "Approved for remote access: you can sign in with a passkey from outside the local network."
            : "Local network only. An admin can approve this account for remote access (passkey sign-in from the internet)."}
        </p>
      )}
      {isGuest && (
        <p className="hint">
          This is a <strong>guest account</strong>: no passkey, so it can't create API keys or change printers and
          profiles. Elsewhere you sign in with your username and a one-time sign-in code. Add a passkey below to
          make it a full account.
        </p>
      )}

      <h3>Appearance</h3>
      <div className="setting-row">
        <div>
          <div className="setting-row-label">Theme</div>
          <p className="hint">This browser only. System follows your device's light or dark setting.</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(
            [
              ["system", "System", "monitor"],
              ["light", "Light", "sun"],
              ["dark", "Dark", "moon"],
            ] as const
          ).map(([value, label, icon]) => (
            <button
              key={value}
              role="radio"
              aria-checked={theme === value}
              className={theme === value ? "active" : ""}
              onClick={() => setTheme(value)}
            >
              <Icon name={icon} /> {label}
            </button>
          ))}
        </div>
      </div>
      <div className="setting-row">
        <div>
          <div className="setting-row-label">3D views</div>
          <p className="hint">This browser only. Match site uses a light background in the model and G-code views when the site is light.</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="3D views">
          {(
            [
              ["dark", "Dark"],
              ["site", "Match site"],
            ] as const
          ).map(([value, label]) => (
            <button key={value} role="radio" aria-checked={viewer === value} className={viewer === value ? "active" : ""} onClick={() => setViewer(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <h3>Groups</h3>
      {me && me.groups.length === 0 && (
        <p className="hint">
          You aren't in any group. <Link to="/groups">Join one</Link>.
        </p>
      )}
      {me && me.groups.length > 0 && (
        <ul className="join-list">
          {me.groups.map((g) => (
            <li key={g.group_id}>
              <Link to={`/groups/${g.group_id}`}>{g.path}</Link>{" "}
              <span className="hint">
                {roleName(roles, g.role).toLowerCase()}
                {g.status === "pending" ? " · waiting for approval" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}

      <PrinterAccess />

      <h3>Limits</h3>
      {usage ? (
        <>
          <h4>Your account, wherever you slice</h4>
          <UsageLines lines={usage.user} showGroup={false} />
          {usage.groups
            .filter((g) => g.lines.length > 0)
            .map((g) => (
              <div key={g.group_id}>
                <h4>When slicing for {g.path}</h4>
                <UsageLines lines={g.lines} />
              </div>
            ))}
        </>
      ) : (
        <p className="hint">Loading…</p>
      )}

      <NotificationSettings />

      {!isGuest && <MySessions />}

      <h3>Passkeys</h3>
      <p className="hint">
        Each device or password manager you sign in from gets its own passkey. Keep at least
        one, or a saved recovery code, or an admin will have to send you a new invite link.
        Your only passkey can't be removed until you add another.
      </p>
      <table className="data-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Created</th>
            <th>Last used</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {passkeys.map((k) => (
            <tr key={k.id}>
              <td>{k.name}</td>
              <td>{k.created_at}</td>
              <td>{k.last_used ?? "never"}</td>
              <td>
                <button className="btn-sm" onClick={() => renamePasskey(k)}>
                  Rename
                </button>{" "}
                <button
                  className="btn-sm btn-danger"
                  onClick={() => removePasskey(k)}
                  disabled={passkeys.length <= 1}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="printer-form" onSubmit={addPasskey}>
        <InputField label="New passkey name" value={newKeyName} onChange={setNewKeyName} placeholder={defaultKeyName()} />
        <button className="btn-primary" type="submit" disabled={passkeyBusy || !browserSupportsWebAuthn()}>
          {passkeyBusy ? "Waiting for your passkey…" : "Add a passkey on this device"}
        </button>
        {passkeyError && <p className="login-error">{passkeyError}</p>}
      </form>

      <h3>{isGuest ? "Sign-in code" : "Recovery code"}</h3>
      {recoveryCode ? (
        <RecoveryCode
          code={recoveryCode}
          onDone={() => setRecoveryCode(null)}
          title={isGuest ? "Save your sign-in code." : undefined}
          intro={
            isGuest
              ? "This replaces your previous code. Sign in elsewhere with your username and this code; each code works once."
              : "This replaces your previous code. It lets you enrol a new passkey if you lose all of them."
          }
        />
      ) : (
        <p>
          <button className="btn-sm" onClick={regenerateRecovery}>
            Generate a new {isGuest ? "sign-in" : "recovery"} code
          </button>{" "}
          <span className="hint">(invalidates the old one; shown once)</span>
        </p>
      )}

      {!isGuest && (
        <>
          <h3>API keys</h3>
          <p className="hint">
            For scripts and other machines: send <code>Authorization: Bearer fsk_…</code> with any
            API request. A key has the same permissions as your account. The key is shown once.
          </p>
          {newApiKey && (
            <div className="card api-key-reveal">
              <p>
                <strong>New key, copy it now:</strong>
              </p>
              <code className="api-key-value">{newApiKey}</code>
              <p>
                <button className="btn-sm" onClick={() => setNewApiKey(null)}>
                  I have copied it
                </button>
              </p>
            </div>
          )}
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Created</th>
                <th>Last used</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 && (
                <tr>
                  <td colSpan={5} className="hint">
                    No API keys yet.
                  </td>
                </tr>
              )}
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td>
                    <code>{k.prefix}</code>
                  </td>
                  <td>{k.created_at}</td>
                  <td>{k.last_used ?? "never"}</td>
                  <td>
                    <button className="btn-sm btn-danger" onClick={() => revokeApiKey(k)}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <form className="printer-form" onSubmit={createApiKey}>
            <InputField
              label="New key name"
              value={apiKeyName}
              onChange={setApiKeyName}
              placeholder="e.g. print-farm-script"
              required
            />
            <button className="btn-primary" type="submit">
              Create API key
            </button>
            {apiKeyError && <p className="login-error">{apiKeyError}</p>}
          </form>

          <h3>Send from your slicer</h3>
          <p className="hint">
            OrcaSlicer, PrusaSlicer and SuperSlicer can send a sliced plate straight here. FarmSlicer acts as an
            OctoPrint print host: "Upload" makes a job, and "Upload and print" also puts the plate in the print
            queue. API keys work on the local network only.
          </p>
          <ol className="hint">
            <li>Create an API key above for the slicer.</li>
            <li>
              In the slicer's printer connection, choose <strong>OctoPrint</strong>. For the host, enter{" "}
              <code>{`${window.location.origin}/api/octoprint`}</code>. Paste the key as the API key, then press Test.
            </li>
            <li>
              For a Bambu printer in OrcaSlicer, open the printer's settings, then Basic information, then Advanced.
              Turn on <strong>Use 3rd-party print host</strong> and <strong>Use 3MF instead of G-code</strong>.
            </li>
          </ol>
          <p className="hint">
            The folder in the slicer's upload dialog picks the group the job is for: type a group's name (or its
            whole path, like <code>Parent/Group</code>). Leave it empty for a job of your own.
          </p>

          <h3>Connect an AI agent</h3>
          <p className="hint">
            Agents such as Claude Code can use FarmSlicer through its MCP server. They can look through a
            printer's camera and list printers, jobs, and the queue. They can also queue plates, pause or stop
            prints, and manage projects. An agent can do what the API key can, and nothing more. Create a key above
            for the agent, then add the server. For Claude Code:
          </p>
          <pre className="hint">
            <code>{`claude mcp add --transport http farmslicer ${window.location.origin}/api/mcp --header "Authorization: Bearer fsk_…"`}</code>
          </pre>
          <p className="hint">
            An agent built into your browser needs no key: while you're signed in, this page offers it the same
            tools through WebMCP, acting as you. {webMcpAvailable() ? "This browser supports it." : "This browser doesn't support WebMCP yet (Chrome has it as a trial)."}
          </p>
        </>
      )}
    </div>
  );
}

interface MyAccess {
  printers: { printer_id: string; name: string; effect: "allow" | "approve" | "deny"; why: string | null }[];
  certifications: { cert_id: string; name: string | null; expires_at: string | null; valid: boolean }[];
}

/** Your certifications, and the printers that are closed to you or ask for approval (src/access.rs). */
function PrinterAccess() {
  const data = useJson<MyAccess>("/api/printer-access/mine").data;
  if (!data) return null;
  const limited = data.printers.filter((p) => p.effect !== "allow");
  if (limited.length === 0 && data.certifications.length === 0) return null;
  return (
    <>
      <h3>Printers</h3>
      {data.certifications.length > 0 && (
        <p>
          Certifications:{" "}
          {data.certifications.map((c, i) => (
            <span key={c.cert_id}>
              {i > 0 && ", "}
              <strong>{c.name}</strong>
              <span className="hint">
                {!c.valid ? " (expired)" : c.expires_at ? ` (until ${localDate(c.expires_at)})` : ""}
              </span>
            </span>
          ))}
        </p>
      )}
      {limited.length === 0 ? (
        <p className="hint">Every printer is open to you.</p>
      ) : (
        <ul className="join-list">
          {limited.map((p) => (
            <li key={p.printer_id}>
              <strong>{p.name}</strong>{" "}
              <span className="hint">{p.effect === "deny" ? "not open to you" : "needs approval"}</span>
              {p.why && <div className="hint">{p.why}</div>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
