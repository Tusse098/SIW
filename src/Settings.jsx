import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { api } from "./api.js";
import { ask, tell } from "./dialog.jsx";
import { ago, linkTo, navigate } from "./hooks.js";
import { registerPasskey } from "./Login.jsx";

export default function Settings({ onSignOut }) {
  const [keys, setKeys] = useState([]);
  const [tokens, setTokens] = useState([]);
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [k, t] = await Promise.all([api("GET", "/auth/passkeys"), api("GET", "/tokens")]);
      setKeys(k);
      setTokens(t);
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => {
    document.title = "Settings · Silly Ideas";
    load();
  }, [load]);

  const addKey = async () => {
    await ask({
      title: "Add a passkey",
      text: "A second one, on another device or password manager, is your way back in if you lose the first.",
      fields: [{ name: "name", label: "Name", value: "", placeholder: "Phone" }],
      action: "Create passkey",
      submit: ({ name }) => registerPasskey(name),
    });
    load();
  };
  const remove = async (title, text, path) => {
    await ask({ title, text, action: "Remove", danger: true, submit: () => api("DELETE", path) });
    load();
  };
  const addToken = async () => {
    const result = await ask({
      title: "New access token",
      fields: [
        { name: "name", label: "Where will you use it?", value: "", placeholder: "Claude Code on my laptop" },
        { name: "canWrite", label: "Can also create and edit notes", type: "checkbox", value: false },
      ],
      action: "Create token",
      submit: (values) => api("POST", "/tokens", values),
    });
    if (result) {
      setCopied(false);
      setCreated(result.token);
    }
    load();
  };
  const signOut = () => api("POST", "/auth/logout").then(() => { navigate("/"); onSignOut(); }, (err) => tell("Couldn't sign out", err.message));

  const command = `claude mcp add --transport http silly-ideas ${location.origin}/mcp --header "Authorization: Bearer ${created}"`;
  const used = (row) => (row.last_used_at ? `last used ${ago(row.last_used_at)}` : "never used");

  return (
    <div className="page">
      <header className="pagehead">
        <a {...linkTo("/")} className="icon" aria-label="Back to projects"><ArrowLeft size={18} /></a>
        <h1>Settings</h1>
        <span className="grow" />
        <button className="button" onClick={signOut}>Sign out</button>
      </header>
      <main className="settings">
        {error && <p className="error" role="alert">{error}</p>}
        <section>
          <div className="listhead"><h2>Passkeys</h2><button className="button" onClick={addKey}>Add passkey</button></div>
          <ul className="rows">
            {keys.map((k) => (
              <li key={k.id}>
                <span><strong>{k.name}</strong><span className="meta">added {ago(k.created_at)}, {used(k)}</span></span>
                {keys.length > 1 && (
                  <button className="button" onClick={() => remove(`Remove “${k.name}”?`, "It will no longer open this site.", `/auth/passkeys/${encodeURIComponent(k.id)}`)}>Remove</button>
                )}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <div className="listhead"><h2>MCP access</h2><button className="button" onClick={addToken}>New token</button></div>
          <p className="muted">Let other AI tools read your projects over MCP. The Claude window on this site is already connected and doesn't need a token.</p>
          {created && (
            <div className="callout">
              <p><strong>Copy this now.</strong> The token won't be shown again. To connect Claude Code, run:</p>
              <pre>{command}</pre>
              <button className="button" onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}>{copied ? "Copied" : "Copy command"}</button>
            </div>
          )}
          <ul className="rows">
            {tokens.map((t) => (
              <li key={t.id}>
                <span><strong>{t.name}</strong><span className="meta">{t.can_write ? "can read and write" : "read only"}, {used(t)}</span></span>
                <button className="button" onClick={() => remove(`Remove “${t.name}”?`, "Anything using this token loses access right away.", `/tokens/${t.id}`)}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
