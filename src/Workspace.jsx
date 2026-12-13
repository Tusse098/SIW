import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Archive, ArrowLeft, Download, Menu, Pencil, Search } from "lucide-react";
import { api, onChange } from "./api.js";
import ClaudeSide, { ClaudeToggle, useClaude } from "./ClaudeSide.jsx";
import { ask, tell } from "./dialog.jsx";
import { ago, docPath, linkTo, navigate } from "./hooks.js";
import { ThemeButton } from "./Home.jsx";
import Tree from "./Tree.jsx";
import DocumentView from "./DocumentView.jsx";
import { buildWeb } from "./web.js";

const ProjectMap = lazy(() => import("./ProjectMap.jsx"));
const WorkspaceContext = createContext(null);
export const useWorkspace = () => useContext(WorkspaceContext);

export default function Workspace({ projectId, docId: askedId, view, onSearch }) {
  const [project, setProject] = useState(null);
  const [error, setError] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [links, setLinks] = useState([]);
  const [claude, setClaude] = useClaude("claude");

  const load = useCallback(
    () =>
      Promise.all([api("GET", `/projects/${projectId}`), api("GET", `/projects/${projectId}/links`)]).then(
        ([nextProject, nextLinks]) => {
          setProject(nextProject);
          setLinks(nextLinks);
        },
        (err) => setError(err.message),
      ),
    [projectId],
  );
  // A project opens at its main note.
  const docId = askedId ?? (view ? null : (project?.main_note_id ?? null));
  useEffect(() => {
    load();
    return onChange((change) => (change.everything || change.projectId === projectId) && load());
  }, [load, projectId]);
  useEffect(() => setDrawer(false), [docId]);
  useEffect(() => {
    if (project && !docId && view !== "map") document.title = `${project.name} · Silly Ideas`;
  }, [project, docId, view]);

  const create = useCallback(
    async (kind, folderId = null, title) => {
      const submit = (values) => api("POST", `/projects/${projectId}/documents`, { kind, folderId, ...values });
      const doc = title
        ? await submit({ title }).catch((err) => tell(`Couldn't create “${title}”`, err.message).then(() => null))
        : await ask({
            title: kind === "note" ? "New note" : "New drawing",
            fields: [{ name: "title", label: "Title", value: "" }],
            action: kind === "note" ? "Create note" : "Create drawing",
            submit,
          });
      if (doc) await load();
      return doc;
    },
    [projectId, load],
  );

  const workspace = useMemo(() => {
    if (!project) return null;
    const byTitle = new Map(project.documents.map((d) => [d.title.toLowerCase(), d]));
    return {
      project,
      reload: load,
      web: buildWeb(project, links),
      setMain: (id) => api("PATCH", `/projects/${projectId}`, { mainNoteId: id }).then(load, (err) => tell("That didn't work", err.message)),
      create,
      find: (title) => byTitle.get(title.split("#")[0].trim().toLowerCase()),
      pathTo: (doc) => docPath({ ...doc, project_id: projectId }),
      open: (doc) => navigate(docPath({ ...doc, project_id: projectId })),
    };
  }, [project, links, projectId, load, create]);

  if (error) return <div className="center"><p>{error}</p><a className="button" {...linkTo("/")}>Back to projects</a></div>;
  if (!project) return null;

  const editProject = () =>
    ask({
      title: "Edit project",
      fields: [
        { name: "name", label: "Name", value: project.name },
        { name: "description", label: "What's the idea?", value: project.description, type: "textarea" },
      ],
      action: "Save",
      submit: (values) => api("PATCH", `/projects/${projectId}`, values).then(load),
    });
  const setArchived = (archived) =>
    api("PATCH", `/projects/${projectId}`, { archived }).then(
      () => (archived ? navigate("/") : load()),
      (err) => tell("That didn't work", err.message),
    );

  // Drawings made by Claude may not have a picture yet, and the zip needs them.
  const download = async (event) => {
    const missing = project.documents.filter((d) => d.kind === "drawing" && !d.has_preview);
    if (!missing.length) return;
    event.preventDefault();
    const { href } = event.currentTarget;
    const { makePreview } = await import("./drawing-svg.js");
    for (const d of missing) await makePreview(d.id).catch((err) => console.error("Couldn't draw the preview", err));
    location.assign(href);
  };

  const tools = <ClaudeToggle open={claude} setOpen={setClaude} />;

  return (
    <WorkspaceContext.Provider value={workspace}>
      <div className="workspace">
        {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
        <aside className={`sidebar ${drawer ? "open" : ""}`}>
          <div className="sidehead">
            <a {...linkTo(project.archived_at ? "/archive" : "/")} className="icon" aria-label="All projects" title="All projects"><ArrowLeft size={18} /></a>
            <a {...linkTo(`/p/${projectId}`)} className="projectname" title={project.name}>{project.name}</a>
            <button className="icon" onClick={onSearch} aria-label="Search" title="Search (Ctrl+K)"><Search size={17} /></button>
          </div>
          <Tree docId={docId} view={view} />
          <div className="sidefoot">
            <a className="icon" href={`/api/projects/${projectId}/export`} onClick={download} download aria-label="Download project" title="Download as an Obsidian vault (.zip)"><Download size={17} /></a>
            {!project.archived_at && <button className="icon" onClick={() => setArchived(true)} aria-label="Archive project" title="Archive project"><Archive size={17} /></button>}
            <span className="grow" />
            <ThemeButton />
          </div>
        </aside>

        <section className="content">
          <button className="icon menu" onClick={() => setDrawer(true)} aria-label="Show files"><Menu size={18} /></button>
          {project.archived_at && (
            <div className="banner"><span>This project is archived.</span><button className="button" onClick={() => setArchived(false)}>Restore</button></div>
          )}
          {docId ? (
            <DocumentView key={docId} id={docId} tools={tools} />
          ) : view === "map" ? (
            <Suspense fallback={null}><ProjectMap tools={tools} /></Suspense>
          ) : (
            <Overview project={project} tools={tools} create={create} onEdit={editProject} />
          )}
        </section>

        {claude && <ClaudeSide room={projectId} onClose={() => setClaude(false)} />}
      </div>
    </WorkspaceContext.Provider>
  );
}

function Overview({ project, tools, create, onEdit }) {
  const { pathTo, open, setMain } = useWorkspace();
  const newest = (kind) =>
    project.documents.filter((d) => d.kind === kind).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const notes = newest("note");
  const drawings = newest("drawing");
  const chooseMain = () =>
    ask({
      title: "Choose main note",
      fields: [{ name: "id", label: "Note", options: notes.map((d) => [d.id, d.title]) }],
      action: "Make it the main note",
      submit: ({ id }) => setMain(Number(id)),
    });
  const add = (kind) => create(kind).then((doc) => doc && open(doc));
  return (
    <>
      <div className="docbar"><span className="grow" />{tools}</div>
      <div className="scroll">
        <main className="overview">
          <div className="title-row">
            <h1>{project.name}</h1>
            <button className="icon" onClick={onEdit} aria-label="Edit name and description" title="Edit name and description"><Pencil size={16} /></button>
          </div>
          {project.description ? <p className="lead">{project.description}</p> : <button className="link" onClick={onEdit}>Describe the idea</button>}
          <section>
            <div className="listhead"><h2>Notes</h2><button className="button" onClick={() => add("note")}>New note</button></div>
            {notes.length > 0 && !project.main_note_id && (
              <div className="callout">
                <p>No main note yet. It's what the project opens with, and the other notes branch off from it.</p>
                <button className="button" onClick={chooseMain}>Choose main note</button>
              </div>
            )}
            {notes.length === 0 && <p className="empty">No notes yet.</p>}
            <ul className="rows">
              {notes.map((d) => (
                <li key={d.id}><a {...linkTo(pathTo(d))}>{d.title}</a><span className="meta">{d.id === project.main_note_id && "Main note · "}{ago(d.updated_at)}</span></li>
              ))}
            </ul>
          </section>
          <section>
            <div className="listhead"><h2>Drawings</h2><button className="button" onClick={() => add("drawing")}>New drawing</button></div>
            {drawings.length === 0 && <p className="empty">No drawings yet.</p>}
            <ul className="gallery">
              {drawings.map((d) => (
                <li key={d.id}><a {...linkTo(pathTo(d))}><DrawingPreview doc={d} /><span>{d.title}</span></a></li>
              ))}
            </ul>
          </section>
        </main>
      </div>
    </>
  );
}

export function DrawingPreview({ doc }) {
  // A missing picture is made here, after which the address has to differ.
  const [state, setState] = useState({});
  const { made, failed } = state.version === doc.version ? state : {};
  if (failed) return <span className="preview blank">Empty drawing</span>;
  const makeOne = () => {
    const done = (result) => setState({ version: doc.version, ...result });
    if (made) return done({ failed: true });
    import("./drawing-svg.js")
      .then(({ makePreview }) => makePreview(doc.id))
      .then((ok) => done(ok ? { made: true } : { failed: true }), () => done({ failed: true }));
  };
  const src = `/api/documents/${doc.id}/preview.svg?v=${doc.version}${made ? "-made" : ""}`;
  return <span className="preview"><img key={src} src={src} alt={doc.title} onError={makeOne} draggable={false} /></span>;
}
