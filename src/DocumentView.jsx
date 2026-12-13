import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Download, History as HistoryIcon, Pencil } from "lucide-react";
import { api, onChange } from "./api.js";
import { tell } from "./dialog.jsx";
import { linkTo, useAutosave, whenSaved } from "./hooks.js";
import { useWorkspace } from "./Workspace.jsx";

const NoteEditor = lazy(() => import("./editor/NoteEditor.jsx"));
const History = lazy(() => import("./History.jsx"));
const DrawingEditor = lazy(() => import("./DrawingEditor.jsx"));

export default function DocumentView({ id, tools }) {
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState("");
  // Remounts the editor when the content was replaced from outside.
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState(false);

  const load = useCallback(async () => {
    try {
      await whenSaved(id);
      setDoc(await api("GET", `/documents/${id}`));
      setRevision((n) => n + 1);
    } catch (err) {
      setError(err.status === 404 ? "This document no longer exists." : err.message);
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  if (error) return <div className="center"><p>{error}</p></div>;
  if (!doc) return <div className="docbar"><span className="grow" />{tools}</div>;
  if (history) {
    const close = () => load().then(() => setHistory(false));
    return <Suspense fallback={null}><History doc={doc} onClose={close} tools={tools} /></Suspense>;
  }
  return <Editor key={revision} doc={doc} reload={load} tools={tools} onHistory={() => setHistory(true)} />;
}

const STATUS = { saved: "Saved", saving: "Saving…", error: "Not saved, retrying…", conflict: "Not saved" };

function Editor({ doc, reload, tools, onHistory }) {
  const { project, reload: reloadProject, pathTo } = useWorkspace();
  const isNote = doc.kind === "note";
  // Notes open for reading, unless there is nothing to read or you last chose to edit.
  const [reading, setReading] = useState(() => isNote && doc.content.trim() !== "" && localStorage.getItem("notes") !== "edit");
  const switchMode = () => {
    localStorage.setItem("notes", reading ? "edit" : "read");
    setReading(!reading);
  };
  useEffect(() => {
    if (!isNote) return;
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "e" || event.target.closest?.(".xterm")) return;
      event.preventDefault();
      event.stopPropagation();
      switchMode();
    };
    addEventListener("keydown", onKey, true); // before the editor, which has its own Ctrl+E
    return () => removeEventListener("keydown", onKey, true);
  });
  const read = useRef(null);
  const save = useAutosave(doc, () => read.current(), doc.kind === "note" ? 600 : 1200);
  const saveRef = useRef(save);
  saveRef.current = save;
  const [title, setTitle] = useState(doc.title);
  const [backlinks, setBacklinks] = useState(doc.backlinks);

  // Renamed from the file tree or by another tab.
  const listed = project.documents.find((d) => d.id === doc.id)?.title;
  const [known, setKnown] = useState(doc.title);
  if (listed && listed !== known) {
    setKnown(listed);
    setTitle(listed);
  }
  useEffect(() => {
    document.title = `${known} · ${project.name}`;
  }, [known, project.name]);

  useEffect(
    () =>
      onChange(async (change) => {
        const s = saveRef.current;
        if (change.everything || (change.projectId === doc.project_id && change.documentId !== doc.id)) {
          const latest = await api("GET", `/documents/${doc.id}`).catch(() => null);
          if (latest) setBacklinks(latest.backlinks);
          if (!change.everything || !latest || latest.version <= s.version()) return;
        } else if (change.documentId !== doc.id || change.mine || change.version <= s.version()) return;
        if (s.isDirty()) s.markConflict();
        else reload();
      }),
    [doc.id, doc.project_id, reload],
  );

  const rename = async () => {
    if (title.trim() === known) return setTitle(known);
    try {
      await save.flush();
      const updated = await api("PATCH", `/documents/${doc.id}`, { title });
      setKnown(updated.title);
      setTitle(updated.title);
      await reloadProject();
    } catch (err) {
      setTitle(known);
      tell("Couldn't rename it", err.message);
    }
  };

  const EditorFor = doc.kind === "note" ? NoteEditor : DrawingEditor;
  const heading = reading ? <h1 className="title">{title}</h1> : (
    <input
      className="title" value={title} aria-label="Title" maxLength={200}
      onChange={(e) => setTitle(e.target.value)} onBlur={rename}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setTitle(known);
      }}
    />
  );

  return (
    <>
      <div className="docbar">
        {isNote ? <Trail id={doc.id} title={known} /> : heading}
        <span className="grow" />
        <span className={`status ${save.status}`} role="status">{STATUS[save.status]}</span>
        {isNote && (
          <button className="button" onClick={switchMode} title={reading ? "Edit (Ctrl+E)" : "Read (Ctrl+E)"}>
            {reading ? <Pencil size={15} aria-hidden /> : <BookOpen size={15} aria-hidden />} {reading ? "Edit" : "Read"}
          </button>
        )}
        <button className="icon" onClick={() => save.flush().then(() => save.isDirty() || onHistory())} aria-label="History" title="History"><HistoryIcon size={17} /></button>
        <a className="icon" href={`/api/documents/${doc.id}/download`} download aria-label="Download" title={doc.kind === "note" ? "Download as Markdown" : "Download as .excalidraw"}><Download size={17} /></a>
        {tools}
      </div>
      {save.status === "conflict" && (
        <div className="banner warn" role="alert">
          <span>This was changed somewhere else while you were editing.</span>
          <button className="button" onClick={() => { save.discard(); reload(); }}>Load the other version</button>
          <button className="button" onClick={() => save.keepMine().catch((err) => tell("Couldn't save", err.message))}>Keep mine</button>
        </div>
      )}
      <Suspense fallback={null}>
        <EditorFor doc={doc} read={read} reading={reading} onChange={save.changed} heading={heading}>
          {backlinks.length > 0 && (
            <section className="backlinks">
              <h2>Linked from</h2>
              <ul>{backlinks.map((b) => <li key={b.id}><a {...linkTo(pathTo(b))}>{b.title}</a></li>)}</ul>
            </section>
          )}
        </EditorFor>
      </Suspense>
    </>
  );
}

/** How this note is reached from the main one. */
function Trail({ id, title }) {
  const { project, web, pathTo } = useWorkspace();
  const main = project.documents.find((d) => d.id === project.main_note_id);
  if (!main || id === main.id) return main ? <span className="trail">Main note</span> : null;
  if (!web.depth.has(id)) return <span className="trail">Not linked from <a {...linkTo(pathTo(main))}>{main.title}</a> yet</span>;
  return (
    <nav className="trail" aria-label="Path from the main note">
      {web.trail(id).map((step) => {
        const doc = project.documents.find((d) => d.id === step);
        return <span key={step}><a {...linkTo(pathTo(doc))}>{doc.title}</a> <i aria-hidden>/</i> </span>;
      })}
      <span aria-current="page">{title}</span>
    </nav>
  );
}
