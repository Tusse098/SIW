import { useCallback, useEffect, useState } from "react";
import { Lightbulb, Moon, Plus, Search, Settings as Cog, Sun } from "lucide-react";
import { api, onChange } from "./api.js";
import ClaudeSide, { useClaude } from "./ClaudeSide.jsx";
import { ask, tell } from "./dialog.jsx";
import { ago, linkTo, navigate, plural, toggleTheme, useTheme } from "./hooks.js";

export function ThemeButton() {
  const dark = useTheme() === "dark";
  return (
    <button className="icon" onClick={toggleTheme} aria-label={dark ? "Use light theme" : "Use dark theme"} title={dark ? "Light theme" : "Dark theme"}>
      {dark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

export async function newProject() {
  const project = await ask({
    title: "New project",
    fields: [
      { name: "name", label: "Name", value: "" },
      { name: "description", label: "What's the idea? (optional)", value: "", type: "textarea" },
    ],
    action: "Create project",
    submit: (values) => api("POST", "/projects", values),
  });
  if (project) navigate(`/p/${project.id}`);
}

export default function Home({ archived, onSearch }) {
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState("");
  const [brainstorm, setBrainstorm] = useClaude("brainstorm");
  const load = useCallback(
    () => api("GET", `/projects${archived ? "?archived=1" : ""}`).then(setProjects, (err) => setError(err.message)),
    [archived],
  );
  useEffect(() => {
    setProjects(null);
    load();
    return onChange(load);
  }, [load]);
  useEffect(() => {
    document.title = archived ? "Archive · Silly Ideas" : "Silly Ideas";
  }, [archived]);

  const restore = (project) =>
    api("PATCH", `/projects/${project.id}`, { archived: false }).then(load, (err) => tell("Couldn't restore it", err.message));

  return (
    <div className="workspace">
    <div className="content scroll"><div className="page">
      <header className="pagehead">
        <a {...linkTo("/")} className="wordmark"><mark>Silly Ideas</mark></a>
        <span className="grow" />
        <button className="icon" onClick={onSearch} aria-label="Search" title="Search (Ctrl+K)"><Search size={18} /></button>
        <ThemeButton />
        <a {...linkTo("/settings")} className="icon" aria-label="Settings" title="Settings"><Cog size={18} /></a>
      </header>
      <main>
        <div className="listhead">
          <nav className="tabs" aria-label="Projects">
            <a {...linkTo("/")} aria-current={archived ? undefined : "page"}>Projects</a>
            <a {...linkTo("/archive")} aria-current={archived ? "page" : undefined}>Archive</a>
          </nav>
          <span className="grow" />
          <button className={`button ${brainstorm ? "on" : ""}`} aria-pressed={brainstorm} onClick={() => setBrainstorm(!brainstorm)}><Lightbulb size={16} aria-hidden /> Brainstorm</button>
          <button className="button primary" onClick={newProject}><Plus size={16} aria-hidden /> New project</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {projects?.length === 0 && (
          <p className="empty">
            {archived ? "Nothing archived. Projects you archive are kept here, and you can restore them any time." : "No projects yet. Start one for that idea you keep thinking about."}
          </p>
        )}
        <ul className="projects">
          {projects?.map((p) => (
            <li key={p.id}>
              <a {...linkTo(`/p/${p.id}`)}>
                <strong>{p.name}</strong>
                {p.description && <span className="desc">{p.description}</span>}
                <span className="meta">
                  {plural(p.notes, "note")}, {plural(p.drawings, "drawing")} · {archived ? `archived ${ago(p.archived_at)}` : `edited ${ago(p.updated_at)}`}
                </span>
              </a>
              {archived && <button className="button" onClick={() => restore(p)}>Restore</button>}
            </li>
          ))}
        </ul>
      </main>
    </div></div>
    {brainstorm && <ClaudeSide room="brainstorm" title="Brainstorm" onClose={() => setBrainstorm(false)} />}
    </div>
  );
}
