import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Code, FileText, ImagePlus, Italic, Link, List, ListChecks, ListOrdered, Minus, PenTool, Plus, Strikethrough, Table } from "lucide-react";
import { api } from "../api.js";
import { ask, tell } from "../dialog.jsx";
import { useWorkspace } from "../Workspace.jsx";
import { linkTo, useRoom } from "../hooks.js";
import { buildExtensions } from "./extensions.jsx";

const LocalMap = lazy(() => import("../ProjectMap.jsx").then((m) => ({ default: m.LocalMap })));

export default function NoteEditor({ doc, read, reading, onChange, heading, children }) {
  const workspace = useWorkspace();
  const documents = useRef([]);
  documents.current = workspace.project.documents.filter((d) => d.id !== doc.id);
  const [popup, setPopup] = useState(null);
  const popupRef = useRef(null);
  popupRef.current = popup;

  const extensions = useMemo(
    () =>
      buildExtensions({
        getDocuments: () => documents.current,
        popup: {
          show: ({ items, command, clientRect }) => setPopup({ items, command, rect: clientRect?.(), index: 0 }),
          hide: () => setPopup(null),
          keyDown: ({ event }) => {
            const p = popupRef.current;
            if (!p?.items.length) return false;
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step) setPopup({ ...p, index: (p.index + step + p.items.length) % p.items.length });
            else if (event.key === "Enter" || event.key === "Tab") p.command(p.items[p.index]);
            else if (event.key === "Escape") setPopup(null);
            else return false;
            return true;
          },
        },
      }),
    [],
  );

  const editorRef = useRef(null);
  const addImages = (files, at) => {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    for (const file of images)
      api("POST", `/projects/${doc.project_id}/attachments`, file).then(
        ({ url }) => {
          const editor = editorRef.current;
          if (!editor || editor.isDestroyed) return;
          const image = { type: "image", attrs: { src: url, alt: file.name?.replace(/\.\w+$/, "") || "Image" } };
          editor.chain().focus().insertContentAt(Math.min(at ?? editor.state.selection.to, editor.state.doc.content.size), image).run();
        },
        (err) => tell("Couldn't add the image", err.message),
      );
    return images.length > 0;
  };

  const editor = useEditor({
    extensions,
    content: doc.content,
    editable: !reading,
    contentType: "markdown",
    editorProps: {
      attributes: { class: "prose", "aria-label": "Note", role: "textbox", "aria-multiline": "true" },
      handlePaste: (_view, event) => addImages(event.clipboardData?.files ?? []),
      handleDrop: (view, event, _slice, moved) =>
        !moved && addImages(event.dataTransfer?.files ?? [], view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
    },
    onUpdate: onChange,
  });
  editorRef.current = editor;
  useEffect(() => {
    read.current = () => ({ content: editor.getMarkdown() });
  }, [editor, read]);

  useEffect(() => editor.setEditable(!reading, false), [editor, reading]);
  useEffect(() => {
    if (!reading) return;
    // Tiptap only saves ticks while editing, but ticking off a list is part of reading it.
    const onTick = ({ target }) => {
      const item = target.matches?.('input[type="checkbox"]') && target.closest("li");
      if (!item) return;
      const pos = editor.view.posAtDOM(item.querySelector("div"), 0) - 1;
      const node = editor.state.doc.nodeAt(pos);
      if (node?.type.name === "taskItem")
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: target.checked }));
    };
    const { dom } = editor.view;
    dom.addEventListener("change", onTick);
    return () => dom.removeEventListener("change", onTick);
  }, [editor, reading]);

  const [host, wide] = useRoom(1020);

  return (
    <>
      {!reading && <Toolbar editor={editor} doc={doc} addImages={addImages} />}
      <div className="scroll" ref={host}>
        <div className={wide ? "with-side" : ""}>
          <main className={`note ${reading ? "reading" : ""}`}>
            {heading}
            <EditorContent editor={editor} />
            {children}
          </main>
          {wide && <Side editor={editor} doc={doc} />}
        </div>
      </div>
      {popup?.rect && popup.items.length > 0 && createPortal(
        <ul className="popup" role="listbox" aria-label="Link to" style={{ left: Math.min(popup.rect.left, innerWidth - 290), ...(popup.rect.bottom > innerHeight - 280 ? { bottom: innerHeight - popup.rect.top + 6 } : { top: popup.rect.bottom + 6 }) }}>
          {popup.items.map((item, i) => (
            <li key={item.id ?? "new"} role="option" aria-selected={i === popup.index} onMouseDown={(e) => { e.preventDefault(); popup.command(item); }}>
              {item.isNew ? <Plus size={15} aria-hidden /> : item.kind === "note" ? <FileText size={15} aria-hidden /> : <PenTool size={15} aria-hidden />}
              <span>{item.isNew ? `Link to new note “${item.title}”` : item.title}</span>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </>
  );
}

/** What surrounds the note, where there is space for it: the map and its headings. */
function Side({ editor, doc }) {
  const { project, web } = useWorkspace();
  const headings = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const found = [];
      e.state.doc.forEach((node, pos) => {
        if (node.type.name === "heading" && node.textContent) found.push({ pos, level: node.attrs.level, text: node.textContent });
      });
      return found;
    },
  });
  const top = Math.min(...headings.map((h) => h.level));
  const smooth = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  return (
    <aside className="noteside">
      {web.around.get(doc.id)?.size > 0 && (
        <section>
          <div className="listhead"><h2>Linked notes</h2><a className="link" {...linkTo(`/p/${project.id}/map`)}>Full map</a></div>
          <Suspense fallback={null}><LocalMap currentId={doc.id} /></Suspense>
        </section>
      )}
      {headings.length > 1 && (
        <nav aria-label="On this page">
          <h2>On this page</h2>
          <ul>
            {headings.map((h) => (
              <li key={h.pos} style={{ paddingLeft: (h.level - top) * 12 }}>
                <button onClick={() => editor.view.nodeDOM(h.pos)?.scrollIntoView({ behavior: smooth, block: "start" })}>{h.text}</button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </aside>
  );
}

function Toolbar({ editor, doc, addImages }) {
  const { project, create } = useWorkspace();
  const picker = useRef(null);
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: [1, 2, 3].find((level) => e.isActive("heading", { level })) ?? (e.isActive("codeBlock") ? "code" : e.isActive("blockquote") ? "quote" : "text"),
      bold: e.isActive("bold"), italic: e.isActive("italic"), strike: e.isActive("strike"), code: e.isActive("code"),
      bulletList: e.isActive("bulletList"), orderedList: e.isActive("orderedList"), taskList: e.isActive("taskList"),
      link: e.isActive("link"), table: e.isActive("table"),
    }),
  });
  const run = () => editor.chain().focus();
  const button = (label, Icon, action, active) => (
    <button type="button" className={`icon ${active ? "on" : ""}`} aria-label={label} title={label} aria-pressed={active} onMouseDown={(e) => e.preventDefault()} onClick={action}><Icon size={17} /></button>
  );

  const setBlock = (value) => {
    const chain = run();
    if (on.block === "quote") chain.lift("blockquote");
    if (value === "text") chain.setParagraph();
    else if (value === "quote") chain.setParagraph().setBlockquote();
    else if (value === "code") chain.setCodeBlock();
    else chain.setHeading({ level: Number(value) });
    chain.run();
  };

  const link = () =>
    ask({
      title: "Link",
      text: "Leave it empty to remove the link.",
      fields: [{ name: "href", label: "Web address", value: editor.getAttributes("link").href ?? "", placeholder: "https://" }],
      action: "Save",
      submit: ({ href }) => {
        let url = href.trim();
        if (!url) return void run().extendMarkRange("link").unsetLink().run();
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
        const { empty } = editor.state.selection;
        const done = empty && !on.link
          ? run().insertContent({ type: "text", text: href.trim(), marks: [{ type: "link", attrs: { href: url } }] }).run()
          : run().extendMarkRange("link").setLink({ href: url }).run();
        if (!done) throw new Error("That address can't be used as a link");
      },
    });

  const drawing = async () => {
    const drawings = project.documents.filter((d) => d.kind === "drawing");
    const embed = (title) => run().insertContent([{ type: "drawingEmbed", attrs: { target: title } }, { type: "text", text: " " }]).run();
    let choice = "";
    if (drawings.length) {
      const picked = await ask({
        title: "Add a drawing",
        fields: [{ name: "id", label: "Drawing", value: "", options: [["", "New drawing…"], ...drawings.map((d) => [d.id, d.title])] }],
        action: "Add",
        submit: (values) => values,
      });
      if (!picked) return;
      choice = picked.id;
    }
    const chosen = choice ? drawings.find((d) => d.id === Number(choice)) : await create("drawing", doc.folder_id);
    if (chosen) embed(chosen.title);
  };

  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <select aria-label="Text style" value={on.block} onChange={(e) => setBlock(e.target.value)}>
        <option value="text">Text</option>
        <option value="1">Heading 1</option>
        <option value="2">Heading 2</option>
        <option value="3">Heading 3</option>
        <option value="quote">Quote</option>
        <option value="code">Code block</option>
      </select>
      <i />
      {button("Bold", Bold, () => run().toggleBold().run(), on.bold)}
      {button("Italic", Italic, () => run().toggleItalic().run(), on.italic)}
      {button("Strikethrough", Strikethrough, () => run().toggleStrike().run(), on.strike)}
      {button("Inline code", Code, () => run().toggleCode().run(), on.code)}
      {button("Web link", Link, link, on.link)}
      <i />
      {button("Bulleted list", List, () => run().toggleBulletList().run(), on.bulletList)}
      {button("Numbered list", ListOrdered, () => run().toggleOrderedList().run(), on.orderedList)}
      {button("Checklist", ListChecks, () => run().toggleTaskList().run(), on.taskList)}
      <i />
      {button("Drawing", PenTool, drawing)}
      {button("Image", ImagePlus, () => picker.current.click())}
      {button("Table", Table, () => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), on.table)}
      {button("Divider", Minus, () => run().setHorizontalRule().run())}
      {on.table && (
        <span className="tabletools">
          <button type="button" onClick={() => run().addRowAfter().run()}>Add row</button>
          <button type="button" onClick={() => run().addColumnAfter().run()}>Add column</button>
          <button type="button" onClick={() => run().deleteRow().run()}>Delete row</button>
          <button type="button" onClick={() => run().deleteColumn().run()}>Delete column</button>
          <button type="button" onClick={() => run().deleteTable().run()}>Delete table</button>
        </span>
      )}
      <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { addImages(e.target.files); e.target.value = ""; }} />
    </div>
  );
}
