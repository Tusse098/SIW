import { useMemo } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { buildExtensions } from "./extensions.jsx";

const ignore = () => {};

/** A note as formatted text that can't be changed, such as an old version. */
export default function NoteReader({ content }) {
  const extensions = useMemo(
    () => buildExtensions({ getDocuments: () => [], popup: { show: ignore, hide: ignore, keyDown: () => false }, readOnlyChecks: false }),
    [],
  );
  const editor = useEditor({
    extensions, content, contentType: "markdown", editable: false, editorProps: { attributes: { class: "prose" } },
  });
  return <EditorContent editor={editor} />;
}
