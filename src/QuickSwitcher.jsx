import { useEffect, useRef, useState } from "react";
import { FileText, Folder, PenTool } from "lucide-react";
import { api } from "./api.js";
import { docPath, navigate } from "./hooks.js";

export default function QuickSwitcher({ projectId, onClose }) {
  const ref = useRef(null);
  const [text, setText] = useState("");
  const [projects, setProjects] = useState([]);
  const [found, setFound] = useState([]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    ref.current.showModal();
    api("GET", "/projects").then(setProjects, () => {});
  }, []);
  useEffect(() => {
    setIndex(0);
    if (!text.trim()) return setFound([]);
    let current = true;
    const timer = setTimeout(
      () => api("GET", `/search?q=${encodeURIComponent(text)}`).then((r) => current && setFound(r), () => {}),
      120,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text]);

  const q = text.trim().toLowerCase();
  // Matches in the open project come first.
  const here = (d) => (d.project_id === projectId ? 0 : 1);
  const items = [
    ...projects
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, q ? 5 : 12)
      .map((p) => ({ key: `p${p.id}`, path: `/p/${p.id}`, icon: Folder, title: p.name, detail: "Project" })),
    ...[...found]
      .sort((a, b) => here(a) - here(b))
      .map((d) => ({ key: `d${d.id}`, path: docPath(d), icon: d.kind === "note" ? FileText : PenTool, title: d.title, detail: d.project, snippet: d.snippet })),
  ];
  const go = (item) => {
    if (!item) return;
    onClose();
    navigate(item.path);
  };
  const onKeyDown = (event) => {
    if (event.key === "Enter") return go(items[index]);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !items.length) return;
    event.preventDefault();
    setIndex((i) => (i + step + items.length) % items.length);
  };

  return (
    <dialog ref={ref} className="switcher" aria-label="Search" onClose={onClose} onMouseDown={(e) => e.target === ref.current && onClose()}>
      <input
        type="text" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown}
        placeholder="Search projects, notes and drawings" aria-label="Search projects, notes and drawings"
        role="combobox" aria-expanded="true" aria-controls="results" aria-activedescendant={items[index] && `r-${items[index].key}`}
        autoComplete="off" autoFocus
      />
      <ul id="results" role="listbox">
        {items.map(({ key, icon: Icon, title, detail, snippet, path }, i) => (
          <li
            key={key} id={`r-${key}`} role="option" aria-selected={i === index}
            ref={i === index ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            onMouseMove={() => setIndex(i)} onClick={() => go({ path })}
          >
            <Icon size={16} aria-hidden />
            <span><strong>{title}</strong><span className="meta">{detail}</span>{snippet && <span className="snippet">{snippet}</span>}</span>
          </li>
        ))}
        {q && !items.length && <li className="none">Nothing matches “{text.trim()}”</li>}
      </ul>
    </dialog>
  );
}
