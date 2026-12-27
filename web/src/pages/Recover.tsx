import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../auth";
import RecoveryCode from "../components/RecoveryCode";
import { defaultKeyName, passkeyProblem, registerPasskey } from "../passkeys";
import SourceFooter from "../components/SourceFooter";
import { InputField } from "../components/FormFields";

/** /recover — lost every passkey: enrol a new one with the recovery code. */
export default function RecoverPage() {
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const [username, setUsername] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await registerPasskey<{ recovery_code: string }>(
        "/api/auth/recover/start",
        { username, code },
        "/api/auth/recover/finish",
        defaultKeyName(),
      );
      setRecoveryCode(res.recovery_code);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    await refresh();
    navigate("/", { replace: true });
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <h1>FarmSlicer</h1>
        {recoveryCode ? (
          <>
            <p>A new passkey is registered and you're signed in. The old recovery code is spent.</p>
            <RecoveryCode code={recoveryCode} onDone={finish} />
          </>
        ) : (
          <>
            <p className="hint">
              Enter your username and the recovery code you saved when you enrolled. Your
              device will then create a new passkey.
            </p>
            <form onSubmit={submit}>
              <InputField
                label="Username"
                value={username}
                onChange={setUsername}
                required
                autoFocus
                autoComplete="username"
              />
              <InputField
                label="Recovery code"
                value={code}
                onChange={setCode}
                placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
                required
                autoComplete="off"
              />
              {passkeyProblem() && <p className="login-error">{passkeyProblem()}</p>}
              <button
                className="btn-primary"
                type="submit"
                disabled={busy || passkeyProblem() !== null}
              >
                {busy ? "Waiting for your passkey…" : "Register a new passkey"}
              </button>
              {error && <p className="login-error">{error}</p>}
            </form>
            <p className="hint">
              <Link to="/">Back to sign in</Link>. No code either? An admin can issue you a new
              invite link.
            </p>
          </>
        )}
      </div>
      <SourceFooter />
    </div>
  );
}
