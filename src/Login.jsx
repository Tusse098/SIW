import { useState } from "react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { api } from "./api.js";

const friendly = (err) =>
  err.name === "NotAllowedError" ? "The passkey request was cancelled or timed out. Try again when you're ready." : err.message;

export async function registerPasskey(name, setupCode) {
  const optionsJSON = await api("POST", "/auth/register/options", { setupCode });
  const response = await startRegistration({ optionsJSON }).catch((err) => {
    throw new Error(
      err.name === "InvalidStateError" ? "This password manager already has a passkey for this site." : friendly(err),
    );
  });
  await api("POST", "/auth/register/verify", { response, name });
}

export default function Login({ needsSetup, onDone }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (needsSetup) await registerPasskey("First passkey", code);
      else {
        const optionsJSON = await api("POST", "/auth/login/options");
        await api("POST", "/auth/login/verify", { response: await startAuthentication({ optionsJSON }) });
      }
      await onDone();
    } catch (err) {
      setError(friendly(err));
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form onSubmit={run}>
        <h1 className="wordmark"><mark>Silly Ideas</mark></h1>
        {needsSetup ? (
          <>
            <p>Create the passkey that will open this site. Enter the setup code from the server log, then save the passkey in your password manager.</p>
            <label className="field">
              <span>Setup code</span>
              <input type="text" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} autoFocus required />
            </label>
          </>
        ) : (
          <p>This notebook is private.</p>
        )}
        <button className="button primary large" disabled={busy}>
          <KeyRound size={18} aria-hidden /> {needsSetup ? "Create passkey" : "Sign in with passkey"}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}
