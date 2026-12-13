import { useEffect, useState } from "react";
import { ChevronRight, EllipsisVertical, FilePlus, FileText, FolderPlus, LayoutGrid, PenTool, SquarePen, Star, Waypoints } from "lucide-react";
import { api } from "./api.js";
import { ask, tell } from "./dialog.jsx";
import { linkTo, navigate } from "./hooks.js";
import { useWorkspace } from "./Workspace.jsx";

const folderLabel = (folders, folder) => {
  const parent = folders.find((f) => f.id === folder.parent_id);
  return parent ? `${folderLabel(folders, parent)} / ${folder.name}` : folder.name;
};

export default function Tree({ docId, view }) {
  const { project, reload, create, open, pathTo, setMain } = useWorkspace();
  const { folders, documents } = project;
  const storageKey = `closed-${project.id}`;
  const [closed, setClosed] = useState(() => new Set(JSON.parse(localStorage.getItem(storageKey) ?? "[]")));
  const [over, setOver] = useState(null);
  const [menu, setMenu] = useState(null);

  useEffect(() => localStorage.setItem(storageKey, JSON.stringify([...closed])), [closed, storageKey]);
  useEffect(() => {
    if (!menu) return;
    const close = (event) => {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (event.type === "pointerdown" && event.target.closest(".rowmenu")) return;
      setMenu(null);
    };
    addEventListener("pointerdown", close);
    addEventListener("keydown", close);
    return () => {
      removeEventListener("pointerdown", close);
      removeEventListener("keydown", close);
    };
  }, [menu]);

  const toggle = (id) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const add = (kind, folderId) => create(kind, folderId).then((doc) => doc && open(doc));
  const addFolder = (parentId = null) =>
    ask({
      title: "New folder",
      fields: [{ name: "name", label: "Name", value: "" }],
      action: "Create folder",
      submit: ({ name }) => api("POST", `/projects/${project.id}/folders`, { name, parentId }).then(reload),
    });

  const urlOf = (item) => (item.kind ? `/documents/${item.id}` : `/folders/${item.id}`);
  const moveTo = (item, target) => api("PATCH", urlOf(item), item.kind ? { folderId: target } : { parentId: target }).then(reload);

  const rename = (item) =>
    ask({
      title: `Rename “${item.title ?? item.name}”`,
      text: item.kind && "Links to it are updated too.",
      fields: [{ name: "name", label: "Name", value: item.title ?? item.name }],
      action: "Rename",
      submit: ({ name }) => api("PATCH", urlOf(item), item.kind ? { title: name } : { name }).then(reload),
    });
  const move = (item) =>
    ask({
      title: `Move “${item.title ?? item.name}”`,
      fields: [{
        name: "target", label: "To", value: String((item.kind ? item.folder_id : item.parent_id) ?? ""),
        options: [["", "Top level"], ...folders.filter((f) => item.kind || f.id !== item.id).map((f) => [f.id, folderLabel(folders, f)])],
      }],
      action: "Move",
      submit: ({ target }) => moveTo(item, target ? Number(target) : null),
    });
  const remove = (item) =>
    ask({
      title: `Delete “${item.title ?? item.name}”?`,
      text: item.kind ? `This ${item.kind} will be gone for good.` : "Only the folder is deleted. Everything inside it moves up one level.",
      action: "Delete",
      danger: true,
      submit: async () => {
        await api("DELETE", urlOf(item));
        if (item.kind && item.id === docId) navigate(`/p/${project.id}`);
        await reload();
      },
    });

  const dragProps = (item) => ({
    draggable: true,
    onDragStart: (event) => {
      event.stopPropagation();
      event.dataTransfer.setData("application/x-idea", JSON.stringify({ id: item.id, kind: item.kind }));
      event.dataTransfer.effectAllowed = "move";
    },
  });
  const dropProps = (folderId) => ({
    onDragOver: (event) => {
      if (!event.dataTransfer.types.includes("application/x-idea")) return;
      event.preventDefault();
      event.stopPropagation();
      setOver(folderId ?? "root");
    },
    onDragLeave: () => setOver(null),
    onDrop: (event) => {
      event.preventDefault();
      event.stopPropagation();
      setOver(null);
      const data = event.dataTransfer.getData("application/x-idea");
      if (!data) return;
      const item = JSON.parse(data);
      if (!item.kind && item.id === folderId) return;
      moveTo(item, folderId).catch((err) => tell("Couldn't move it", err.message));
    },
  });

  const menuFor = (item) => {
    const key = item.kind ? `d${item.id}` : `f${item.id}`;
    const action = (label, run, danger) => (
      <button role="menuitem" className={danger ? "danger" : ""} onClick={() => { setMenu(null); run(); }}>{label}</button>
    );
    return (
      <span className="rowmenu">
        <button className="icon small" aria-label={`Actions for ${item.title ?? item.name}`} aria-haspopup="menu" aria-expanded={menu === key} onClick={() => setMenu(menu === key ? null : key)}>
          <EllipsisVertical size={15} />
        </button>
        {menu === key && (
          <span className="menu-list" role="menu">
            {!item.kind && action("New note here", () => add("note", item.id))}
            {!item.kind && action("New drawing here", () => add("drawing", item.id))}
            {!item.kind && action("New folder here", () => addFolder(item.id))}
            {item.kind === "note" && item.id !== project.main_note_id && action("Make main note", () => setMain(item.id))}
            {action("Rename", () => rename(item))}
            {action("Move", () => move(item))}
            {item.kind && <a role="menuitem" href={`/api/documents/${item.id}/download`} download onClick={() => setMenu(null)}>Download</a>}
            {action("Delete", () => remove(item), true)}
          </span>
        )}
      </span>
    );
  };

  const level = (parentId) => (
    <ul>
      {folders.filter((f) => f.parent_id === parentId).map((f) => (
        <li key={`f${f.id}`} {...dropProps(f.id)}>
          <div className={`row ${over === f.id ? "over" : ""}`} {...dragProps(f)}>
            <button className="label" onClick={() => toggle(f.id)} aria-expanded={!closed.has(f.id)}>
              <ChevronRight size={15} className="chevron" aria-hidden /><span>{f.name}</span>
            </button>
            {menuFor(f)}
          </div>
          {!closed.has(f.id) && level(f.id)}
        </li>
      ))}
      {documents.filter((d) => d.folder_id === parentId).map((d) => (
        <li key={`d${d.id}`}>
          <div className={`row ${d.id === docId ? "current" : ""}`} {...dragProps(d)}>
            <a className="label" {...linkTo(pathTo(d))} aria-current={d.id === docId ? "page" : undefined} draggable={false}>
              {d.id === project.main_note_id ? <Star size={15} aria-label="Main note" /> : d.kind === "note" ? <FileText size={15} aria-label="Note" /> : <PenTool size={15} aria-label="Drawing" />}<span>{d.title}</span>
            </a>
            {menuFor(d)}
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <nav className={`tree ${over === "root" ? "over" : ""}`} aria-label="Files" {...dropProps(null)}>
      <div className="treebar">
        <button className="icon" onClick={() => add("note", null)} aria-label="New note" title="New note"><FilePlus size={17} /></button>
        <button className="icon" onClick={() => add("drawing", null)} aria-label="New drawing" title="New drawing"><SquarePen size={17} /></button>
        <button className="icon" onClick={() => addFolder()} aria-label="New folder" title="New folder"><FolderPlus size={17} /></button>
        <span className="grow" />
        <a {...linkTo(`/p/${project.id}/map`)} className={`icon ${view === "map" ? "on" : ""}`} aria-label="Map" title="Map of how the notes link"><Waypoints size={17} /></a>
        <a {...linkTo(`/p/${project.id}/overview`)} className={`icon ${view === "overview" ? "on" : ""}`} aria-label="Overview" title="Overview of the project"><LayoutGrid size={17} /></a>
      </div>
      {level(null)}
    </nav>
  );
}
