import { strToU8, zipSync } from "fflate";
import { query } from "./db.js";
import { config } from "./config.js";
import { IMAGE_TYPES, folderPath, getDocument, getProject } from "./store.js";

const fileSafe = (name) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/^\.+|\.+$/g, "").trim() || "project";
const ATTACHMENT = /\/api\/attachments\/([0-9a-f]{32})/g;

export async function exportDocument(id) {
  const doc = await getDocument(id);
  return doc.kind === "note"
    ? {
        name: `${doc.title}.md`,
        type: "text/markdown; charset=utf-8",
        body: doc.content.replace(ATTACHMENT, (path) => config.origin + path),
      }
    : { name: `${doc.title}.excalidraw`, type: "application/json", body: doc.content };
}

/** A zip that opens directly as an Obsidian vault. */
export async function exportProject(id) {
  const project = await getProject(id);
  const documents = await query("SELECT * FROM documents WHERE project_id = ?", [id]);
  const attachments = await query("SELECT id, mime, data FROM attachments WHERE project_id = ?", [id]);
  const images = new Map(attachments.map((a) => [a.id, `attachments/${a.id}.${IMAGE_TYPES[a.mime]}`]));
  const drawings = new Map(
    documents.filter((d) => d.kind === "drawing").map((d) => [d.title.toLowerCase(), d]),
  );
  const root = fileSafe(project.name);
  const files = {};
  const used = new Set();

  for (const folder of project.folders) files[`${root}/${folderPath(project.folders, folder.id)}/`] = new Uint8Array();

  for (const doc of documents) {
    const folder = folderPath(project.folders, doc.folder_id);
    const base = `${root}/${folder ? `${folder}/` : ""}${doc.title}`;
    if (doc.kind === "drawing") {
      files[`${base}.excalidraw`] = strToU8(doc.content);
      if (doc.preview) files[`${base}.svg`] = strToU8(doc.preview);
      continue;
    }
    const up = "../".repeat(folder ? folder.split("/").length : 0);
    files[`${base}.md`] = strToU8(
      doc.content
        // Obsidian needs the file extension to link to anything but a note.
        .replace(/(!?)\[\[([^\[\]|#]+)((?:\|[^\[\]]*)?)\]\]/g, (all, bang, target, alias) => {
          const drawing = drawings.get(target.trim().toLowerCase());
          if (!drawing) return all;
          // The website shows every linked drawing, so the downloaded notes do too.
          return drawing.preview ? `![[${drawing.title}.svg]]` : `${bang}[[${drawing.title}.excalidraw${alias}]]`;
        })
        .replace(ATTACHMENT, (path, imageId) => {
          if (!images.has(imageId)) return path;
          used.add(imageId);
          return up + images.get(imageId);
        }),
    );
  }
  for (const a of attachments) if (used.has(a.id)) files[`${root}/${images.get(a.id)}`] = new Uint8Array(a.data);
  const main = documents.find((d) => d.id === project.main_note_id);
  if ((project.description || main) && !documents.some((d) => d.title.toLowerCase() === "readme"))
    files[`${root}/README.md`] = strToU8([`# ${project.name}`, project.description, main && `Start with [[${main.title}]].`].filter(Boolean).join("\n\n") + "\n");

  return { name: `${root}.zip`, type: "application/zip", body: Buffer.from(zipSync(files)) };
}
