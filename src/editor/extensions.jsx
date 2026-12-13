import { InputRule, Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import { Placeholder } from "@tiptap/extensions";
import { PluginKey, TextSelection } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { PenTool } from "lucide-react";
import { DrawingPreview, useWorkspace } from "../Workspace.jsx";

// ---------- [[Title]] and ![[Drawing]] ----------

function WikiLinkView(props) {
  const { node, selected } = props;
  const { find, pathTo, open, create } = useWorkspace();
  const { target, alias } = node.attrs;
  const doc = find(target);
  // Linking to a drawing shows it, whichever way the link is written.
  if (doc?.kind === "drawing") return <DrawingEmbedView {...props} />;
  const onClick = async (event) => {
    if (doc && (event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    const destination = doc ?? (await create("note", null, target.split("#")[0].trim()));
    if (destination) open(destination);
  };
  return (
    <NodeViewWrapper as="span" className={selected ? "selected" : ""}>
      <a className={`wikilink ${doc ? "" : "missing"}`} href={doc ? pathTo(doc) : "#"} onClick={onClick} title={doc ? undefined : `Create “${target}”`} draggable={false}>
        {alias || target}
      </a>
    </NodeViewWrapper>
  );
}

function DrawingEmbedView({ node, selected }) {
  const { find, pathTo, open } = useWorkspace();
  const doc = find(node.attrs.target);
  if (doc?.kind !== "drawing")
    return <NodeViewWrapper as="span" className={`embed missing ${selected ? "selected" : ""}`}>No drawing called “{node.attrs.target}”</NodeViewWrapper>;
  return (
    <NodeViewWrapper as="span" className={`embed ${selected ? "selected" : ""}`}>
      <a href={pathTo(doc)} draggable={false} onClick={(event) => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); open(doc); }}>
        <DrawingPreview doc={doc} />
        <span className="caption"><PenTool size={13} aria-hidden /> {node.attrs.alias || doc.title} <span className="hint">Open to edit</span></span>
      </a>
    </NodeViewWrapper>
  );
}

/** An inline node written as `${open}Target|alias]]` in Markdown. */
function linkNode({ name, open, View }) {
  const escaped = open.replace(/[[\]!]/g, "\\$&");
  const syntax = new RegExp(`^${escaped}([^\\[\\]|\\n]+)(?:\\|([^\\[\\]\\n]*))?\\]\\]`);
  const text = ({ attrs }) => `${open}${attrs.target}${attrs.alias ? `|${attrs.alias}` : ""}]]`;
  return Node.create({
    name,
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => ({ target: { default: "" }, alias: { default: null } }),
    parseHTML: () => [{
      tag: `span[data-${name.toLowerCase()}]`,
      getAttrs: (el) => ({ target: el.getAttribute("target"), alias: el.getAttribute("alias") }),
    }],
    renderHTML: ({ HTMLAttributes, node }) => ["span", mergeAttributes(HTMLAttributes, { [`data-${name.toLowerCase()}`]: "" }), text(node)],
    renderText: ({ node }) => text(node),
    addNodeView: () => ReactNodeViewRenderer(View, { as: "span" }),
    addInputRules() {
      return [new InputRule({
        find: new RegExp(`${open === "[[" ? "(?<!!)" : ""}${escaped}([^\\[\\]|]+)(?:\\|([^\\[\\]]*))?\\]\\]$`),
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create({ target: match[1].trim(), alias: match[2] || null }));
        },
      })];
    },
    markdownTokenName: name,
    markdownTokenizer: {
      name,
      level: "inline",
      start: (src) => src.indexOf(open),
      tokenize(src) {
        const match = syntax.exec(src);
        if (match) return { type: name, raw: match[0], target: match[1].trim(), alias: match[2] || null };
      },
    },
    parseMarkdown: (token, helpers) => helpers.createNode(name, { target: token.target, alias: token.alias }),
    renderMarkdown: text,
  });
}

const WikiLink = linkNode({ name: "wikiLink", open: "[[", View: WikiLinkView });
const DrawingEmbed = linkNode({ name: "drawingEmbed", open: "![[", View: DrawingEmbedView });

/** Typing [[ offers every note and drawing in the project. */
const LinkSuggestions = (getDocuments, popup) =>
  WikiLink.extend({
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          pluginKey: new PluginKey("linkSuggestions"),
          char: "[[",
          allowSpaces: true,
          allowedPrefixes: null,
          items: ({ query }) => {
            const q = query.trim().toLowerCase();
            const all = getDocuments();
            const items = all.filter((d) => d.title.toLowerCase().includes(q)).slice(0, 8);
            if (q && !/[\]|#]/.test(q) && !all.some((d) => d.title.toLowerCase() === q)) items.push({ title: query.trim(), isNew: true });
            return items;
          },
          command: ({ editor, range, props }) => {
            const before = editor.state.doc.textBetween(Math.max(0, range.from - 1), range.from, "\n", " ");
            const embed = props.kind === "drawing";
            editor.chain().focus()
              .insertContentAt(embed && before === "!" ? { from: range.from - 1, to: range.to } : range, [
                { type: embed ? "drawingEmbed" : "wikiLink", attrs: { target: props.title } },
                { type: "text", text: " " },
              ])
              .run();
          },
          render: () => ({
            onStart: popup.show,
            onUpdate: popup.show,
            onKeyDown: popup.keyDown,
            onExit: popup.hide,
          }),
        }),
      ];
    },
  });

/** Lets "- [ ] " become a checkbox even though "- " has already made a bullet. */
const Checkbox = TaskItem.extend({
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX])\]\s$/,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if ($from.node(-1)?.type.name !== "listItem") return null;
          const index = $from.index(-2);
          const listPos = $from.before(-2);
          const { tr, schema } = state;
          tr.delete(range.from, range.to);
          // Take this item out of its list, leaving the items around it as they were.
          const list = tr.doc.nodeAt(listPos);
          const items = [];
          list.forEach((item) => items.push(item));
          const before = items.slice(0, index);
          const after = items.slice(index + 1);
          const task = schema.nodes.taskItem.create({ checked: match[1] !== " " }, items[index].content);
          const parts = [
            ...(before.length ? [list.type.create(list.attrs, before)] : []),
            schema.nodes.taskList.create(null, task),
            ...(after.length ? [list.type.create(null, after)] : []),
          ];
          tr.replaceWith(listPos, listPos + list.nodeSize, parts);
          const taskPos = listPos + (before.length ? parts[0].nodeSize : 0);
          tr.setSelection(TextSelection.create(tr.doc, taskPos + 3));
        },
      }),
      ...(this.parent?.() ?? []),
    ];
  },
});

export const buildExtensions = ({ getDocuments, popup, readOnlyChecks = true }) => [
  StarterKit.configure({
    underline: false, // Markdown has no underline
    link: { openOnClick: true, defaultProtocol: "https" },
  }),
  TaskList,
  // While reading, NoteEditor saves the tick itself.
  Checkbox.configure({ nested: true, onReadOnlyChecked: () => readOnlyChecks }),
  TableKit.configure({ table: { resizable: false } }),
  Image.configure({ inline: true }),
  Placeholder.configure({ placeholder: "Write something. Type [[ to link to another note or drawing." }),
  LinkSuggestions(getDocuments, popup),
  DrawingEmbed,
  Markdown,
];
