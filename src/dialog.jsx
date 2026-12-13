import { useEffect, useRef, useState } from "react";

let show;

/**
 * Asks the user something and resolves once the dialog closes.
 * `submit(values)` does the work; if it throws, the dialog stays open with the
 * message. Resolves to submit's result, or undefined if cancelled.
 *
 * ask({ title, text, fields: [{ name, label, value, type, options }], action, danger, submit })
 */
export const ask = (options) => new Promise((resolve) => show({ ...options, resolve }));
export const tell = (title, text) => ask({ title, text, action: "OK", noCancel: true, submit: () => true });

export function DialogHost() {
  const [current, setCurrent] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  show = (options) => {
    current?.resolve();
    setError("");
    setBusy(false);
    setCurrent(options);
  };

  useEffect(() => {
    if (!current) return;
    if (!ref.current.open) ref.current.showModal();
    ref.current.querySelector("input[type=text], textarea")?.select();
  }, [current]);

  if (!current) return null;
  const { title, text, fields = [], action, danger, noCancel, submit, resolve } = current;
  const close = (result) => {
    setCurrent(null);
    resolve(result);
  };

  async function onSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(
      fields.map((f) => [f.name, f.type === "checkbox" ? form[f.name].checked : form[f.name].value]),
    );
    setBusy(true);
    setError("");
    try {
      close((await submit(values)) ?? true);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
      onMouseDown={(event) => event.target === ref.current && !busy && close()}
    >
      <form onSubmit={onSubmit}>
        <h2 id="dialog-title">{title}</h2>
        {text && <p className="muted">{text}</p>}
        {fields.map((f) =>
          f.type === "checkbox" ? (
            <label key={f.name} className="check">
              <input type="checkbox" name={f.name} defaultChecked={f.value} /> {f.label}
            </label>
          ) : (
            <label key={f.name} className="field">
              <span>{f.label}</span>
              {f.options ? (
                <select name={f.name} defaultValue={f.value}>
                  {f.options.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              ) : f.type === "textarea" ? (
                <textarea name={f.name} defaultValue={f.value} rows={3} placeholder={f.placeholder} />
              ) : (
                <input type="text" name={f.name} defaultValue={f.value} placeholder={f.placeholder} autoComplete="off" />
              )}
            </label>
          ),
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          {!noCancel && <button type="button" className="button" onClick={() => close()} disabled={busy}>Cancel</button>}
          <button className={`button ${danger ? "danger" : "primary"}`} disabled={busy}>{action}</button>
        </div>
      </form>
    </dialog>
  );
}
