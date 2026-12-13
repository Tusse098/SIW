import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { diffLines } from "diff";
import { api, onChange } from "./api.js";
import { ask } from "./dialog.jsx";
import { ago } from "./hooks.js";

const NoteReader = lazy(() => import("./editor/NoteReader.jsx"));

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const who = (version) => version.author ?? "You";

/** Old versions of a note or drawing, in place of its editor. */
export default function History({ doc, onClose, tools }) {
  const [versions, setVersions] = useState(null);
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState("");
  const [changes, setChanges] = useState(false);
  const base = `/documents/${doc.id}/versions`;

  const load = useCallback(() => api("GET", base).then(setVersions, (err) => setError(err.message)), [base]);
  useEffect(() => {
    load();
    return onChange((change) => (change.everything || change.documentId === doc.id) && load());
  }, [load, doc.id]);

  const index = Math.max(0, versions?.findIndex((v) => v.id === picked) ?? 0);
  const version = versions?.[index];

  const rename = () =>
    ask({
      title: "Name this version",
      fields: [{ name: "name", label: "Name", value: version.message ?? "", placeholder: "Before the big rewrite" }],
      action: "Save name",
      submit: (values) => api("PATCH", `${base}/${version.id}`, values).then(load),
    });
  const restore = async () => {
    const done = await ask({
      title: "Restore this version?",
      text: "It replaces the current content. The current content stays in the history, so you can go back.",
      action: "Restore",
      submit: () => api("POST", `${base}/${version.id}/restore`),
    });
    if (done) onClose();
  };

  return (
    <>
      <div className="docbar">
        <button className="icon" onClick={onClose} aria-label="Back to editing" title="Back to editing"><ArrowLeft size={18} /></button>
        <strong className="doctitle">History of {doc.title}</strong>
        <span className="grow" />
        {tools}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {version && (
        <div className="history">
          <ol className="versions" aria-label="Versions">
            {versions.map((v, i) => (
              <li key={v.id}>
                <button className={i === index ? "on" : ""} aria-current={i === index} onClick={() => setPicked(v.id)}>
                  <b>{v.message ?? (i === versions.length - 1 ? "Created" : "Edited")}</b>
                  <span className="meta" title={when.format(new Date(v.saved_at))}>{who(v)} · {ago(v.saved_at)}{i === 0 && " · current"}</span>
                </button>
              </li>
            ))}
          </ol>
          <section className="version">
            <div className="versionhead">
              <span className="meta">{who(version)}, {when.format(new Date(version.saved_at))}</span>
              <span className="grow" />
              {doc.kind === "note" && (
                <button className={`button ${changes ? "on" : ""}`} aria-pressed={changes} onClick={() => setChanges(!changes)}>Show changes</button>
              )}
              <button className="button" onClick={rename}>Name this version</button>
              {index > 0 && <button className="button primary" onClick={restore}>Restore</button>}
            </div>
            {/* saved_at changes while your own edits are still being grouped */}
            <Content key={`${version.id} ${version.saved_at}`} base={base} kind={doc.kind} changes={changes} id={version.id} previousId={versions[index + 1]?.id} />
          </section>
        </div>
      )}
    </>
  );
}

function Content({ base, kind, id, previousId, changes }) {
  const [view, setView] = useState(null);
  useEffect(() => {
    let gone = false;
    const read = (versionId) => api("GET", `${base}/${versionId}`).then((v) => v.content);
    (async () => {
      if (kind === "drawing") {
        const { drawStored } = await import("./drawing-svg.js");
        const svg = await drawStored(await read(id));
        return svg ? { image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` } : { empty: "Empty drawing" };
      }
      const [content, previous] = await Promise.all([read(id), previousId ? read(previousId) : ""]);
      const parts = diffLines(previous, content, { stripTrailingCr: true });
      return parts.length ? { parts, content } : { empty: "Empty note" };
    })().then(
      (result) => gone || setView(result),
      (err) => gone || setView({ empty: err.message }),
    );
    return () => (gone = true);
  }, [base, kind, id, previousId]);

  if (!view) return null;
  if (view.empty) return <p className="empty">{view.empty}</p>;
  if (view.image) return <div className="preview big"><img src={view.image} alt="The drawing in this version" /></div>;
  if (!changes) return <Suspense fallback={null}><div className="note reading old"><NoteReader content={view.content} /></div></Suspense>;
  return (
    <div className="diff">
      {view.parts.map((part, i) => {
        const Tag = part.added ? "ins" : part.removed ? "del" : "span";
        return <Tag key={i}>{part.value.replace(/\n$/, "") || "\u200b"}</Tag>;
      })}
    </div>
  );
}
