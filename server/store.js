// Every read and write of project data goes through here, so the website and
// the MCP server share the same rules.
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { query, transaction } from "./db.js";
import { HttpError, badRequest, notFound } from "./errors.js";
import { describeScene } from "./scene.js";
import * as history from "./history.js";

export const events = new EventEmitter();
events.setMaxListeners(0);

// `by` identifies the browser tab that made a change so it can skip its own echo.
const changed = (projectId, by, documentId, version) =>
  events.emit("change", { projectId, by, documentId, version });

const WIKILINK = /(!?)\[\[([^\[\]|#]+)(#[^\[\]|]*)?(\|[^\[\]]*)?\]\]/g;
const sameTitle = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Titles and folder names become file names on export and link targets in notes. */
export function cleanName(value, what = "Title") {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name) throw badRequest(`${what} can't be empty`);
  if (name.length > 200) throw badRequest(`${what} can be at most 200 characters`);
  if (/[\\/:*?"<>|#^[\]\x00-\x1f]/.test(name))
    throw badRequest(`${what} can't contain any of \\ / : * ? " < > | # ^ [ ]`);
  if (/^\.|\.$/.test(name)) throw badRequest(`${what} can't start or end with a dot`);
  return name;
}

function cleanProjectName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw badRequest("Project name can't be empty");
  if (name.length > 200) throw badRequest("Project name can be at most 200 characters");
  return name;
}

const touchProject = (id, conn) =>
  query("UPDATE projects SET updated_at = NOW() WHERE id = ?", [id], conn);

// ---------- projects ----------

export function listProjects({ archived = false } = {}) {
  return query(
    `SELECT p.id, p.name, p.description, p.archived_at, p.created_at, p.updated_at,
       (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id AND d.kind = 'note') AS notes,
       (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id AND d.kind = 'drawing') AS drawings
     FROM projects p
     WHERE p.archived_at IS ${archived ? "NOT NULL" : "NULL"}
     ORDER BY p.updated_at DESC, p.id DESC`,
  );
}

export async function getProject(id) {
  const [project] = await query("SELECT * FROM projects WHERE id = ?", [id]);
  if (!project) throw notFound("Project");
  const [folders, documents] = await Promise.all([
    query("SELECT id, parent_id, name FROM folders WHERE project_id = ? ORDER BY name", [id]),
    query(
      `SELECT id, folder_id, kind, title, version, updated_at, preview IS NOT NULL AS has_preview
       FROM documents WHERE project_id = ? ORDER BY title`,
      [id],
    ),
  ]);
  return { ...project, folders, documents };
}

export async function createProject({ name, description = "" }, by) {
  const { insertId } = await query("INSERT INTO projects (name, description) VALUES (?, ?)", [
    cleanProjectName(name),
    String(description),
  ]);
  changed(insertId, by);
  return getProject(insertId);
}

export async function updateProject(id, { name, description, archived, mainNoteId }, by) {
  const project = await getProject(id);
  if (mainNoteId != null && !project.documents.some((d) => d.id === mainNoteId && d.kind === "note"))
    throw badRequest("The main note must be a note in this project");
  const archivedAt =
    archived === undefined ? project.archived_at : archived ? (project.archived_at ?? new Date()) : null;
  await query(
    "UPDATE projects SET name = ?, description = ?, archived_at = ?, main_note_id = ?, updated_at = NOW() WHERE id = ?",
    [
      name === undefined ? project.name : cleanProjectName(name),
      description === undefined ? project.description : String(description),
      archivedAt,
      mainNoteId === undefined ? project.main_note_id : mainNoteId,
      id,
    ],
  );
  changed(id, by);
  return getProject(id);
}

// ---------- folders ----------

async function getFolder(id, conn) {
  const [folder] = await query("SELECT * FROM folders WHERE id = ?", [id], conn);
  if (!folder) throw notFound("Folder");
  return folder;
}

async function assertFolderIn(projectId, folderId, conn) {
  if (folderId == null) return null;
  const folder = await getFolder(folderId, conn);
  if (folder.project_id !== projectId) throw badRequest("Folder belongs to another project");
  return folder.id;
}

async function assertFolderNameFree(projectId, parentId, name, exceptId = 0, conn) {
  const [clash] = await query(
    "SELECT id FROM folders WHERE project_id = ? AND parent_id <=> ? AND name = ? AND id <> ?",
    [projectId, parentId, name, exceptId],
    conn,
  );
  if (clash) throw new HttpError(409, `There is already a folder called "${name}" here`);
}

export async function createFolder(projectId, { name, parentId = null }, by) {
  await getProject(projectId);
  const clean = cleanName(name, "Folder name");
  const parent = await assertFolderIn(projectId, parentId);
  await assertFolderNameFree(projectId, parent, clean);
  const { insertId } = await query(
    "INSERT INTO folders (project_id, parent_id, name) VALUES (?, ?, ?)",
    [projectId, parent, clean],
  );
  changed(projectId, by);
  return getFolder(insertId);
}

export async function updateFolder(id, { name, parentId }, by) {
  const folder = await transaction(async (conn) => {
    const current = await getFolder(id, conn);
    const nextName = name === undefined ? current.name : cleanName(name, "Folder name");
    const nextParent =
      parentId === undefined
        ? current.parent_id
        : await assertFolderIn(current.project_id, parentId, conn);
    for (let cursor = nextParent; cursor != null; ) {
      if (cursor === id) throw badRequest("A folder can't be moved inside itself");
      cursor = (await getFolder(cursor, conn)).parent_id;
    }
    await assertFolderNameFree(current.project_id, nextParent, nextName, id, conn);
    await query("UPDATE folders SET name = ?, parent_id = ? WHERE id = ?", [nextName, nextParent, id], conn);
    return getFolder(id, conn);
  });
  changed(folder.project_id, by);
  return folder;
}

/** Removes the folder only. Whatever is inside moves up one level. */
export async function deleteFolder(id, by) {
  const projectId = await transaction(async (conn) => {
    const folder = await getFolder(id, conn);
    const children = await query("SELECT id, name FROM folders WHERE parent_id = ?", [id], conn);
    for (const child of children)
      await assertFolderNameFree(folder.project_id, folder.parent_id, child.name, id, conn);
    await query("UPDATE folders SET parent_id = ? WHERE parent_id = ?", [folder.parent_id, id], conn);
    await query("UPDATE documents SET folder_id = ? WHERE folder_id = ?", [folder.parent_id, id], conn);
    await query("DELETE FROM folders WHERE id = ?", [id], conn);
    return folder.project_id;
  });
  changed(projectId, by);
}

/** Finds or creates nested folders from a path such as "Design/API". */
export async function ensureFolderPath(projectId, folderPath, by) {
  let parentId = null;
  for (const part of (folderPath ?? "").split("/").map((p) => p.trim()).filter(Boolean)) {
    const name = cleanName(part, "Folder name");
    const [existing] = await query(
      "SELECT id FROM folders WHERE project_id = ? AND parent_id <=> ? AND name = ?",
      [projectId, parentId, name],
    );
    parentId = existing ? existing.id : (await createFolder(projectId, { name, parentId }, by)).id;
  }
  return parentId;
}

export function folderPath(folders, folderId) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts = [];
  for (let f = byId.get(folderId); f; f = byId.get(f.parent_id)) parts.unshift(f.name);
  return parts.join("/");
}

// ---------- documents ----------

const EMPTY_SCENE = JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} });

async function findDocument(id, conn, lock = false) {
  const [doc] = await query(`SELECT * FROM documents WHERE id = ?${lock ? " FOR UPDATE" : ""}`, [id], conn);
  if (!doc) throw notFound("Document");
  return doc;
}

export async function getDocument(id) {
  const { preview, drawing_text, ...doc } = await findDocument(id);
  const notes = await query(
    `SELECT id, title, content FROM documents
     WHERE project_id = ? AND kind = 'note' AND id <> ? AND content LIKE '%[[%' ORDER BY title`,
    [doc.project_id, id],
  );
  const backlinks = notes
    .filter((n) => [...n.content.matchAll(WIKILINK)].some((m) => sameTitle(m[2], doc.title)))
    .map(({ id, title }) => ({ id, title }));
  return { ...doc, backlinks, description: drawing_text };
}

/** Which note links to what within a project, as [from, to] ids without repeats. */
export async function getLinks(projectId) {
  const documents = await query(
    "SELECT id, title, IF(kind = 'note' AND content LIKE '%[[%', content, '') AS content FROM documents WHERE project_id = ?",
    [projectId],
  );
  const byTitle = new Map(documents.map((d) => [d.title.trim().toLowerCase(), d.id]));
  return documents.flatMap(({ id, content }) => {
    const targets = new Set([...content.matchAll(WIKILINK)].map((m) => byTitle.get(m[2].trim().toLowerCase())));
    return [...targets].filter((to) => to && to !== id).map((to) => [id, to]);
  });
}

export async function getPreview(id) {
  return (await findDocument(id)).preview;
}

function checkContent(kind, content) {
  if (typeof content !== "string") throw badRequest("Content must be text");
  if (kind === "drawing") {
    let scene;
    try {
      scene = JSON.parse(content);
    } catch {}
    if (!Array.isArray(scene?.elements)) throw badRequest("That isn't an Excalidraw drawing");
  }
  return content;
}

const duplicateTitle = (err, title) =>
  err.code === "ER_DUP_ENTRY"
    ? new HttpError(409, `This project already has a note or drawing called "${title}"`)
    : err;

/** `change` is { author, message } for the history; the owner needs neither. */
export async function createDocument(projectId, { kind, title, content, folderId = null }, by, change = {}) {
  if (kind !== "note" && kind !== "drawing") throw badRequest("Kind must be note or drawing");
  await getProject(projectId);
  const clean = cleanName(title);
  const folder = await assertFolderIn(projectId, folderId);
  const body = checkContent(kind, content ?? (kind === "drawing" ? EMPTY_SCENE : ""));
  let insertId;
  try {
    insertId = await transaction(async (conn) => {
      const { insertId: id } = await query(
        "INSERT INTO documents (project_id, folder_id, kind, title, content, drawing_text) VALUES (?, ?, ?, ?, ?, ?)",
        [projectId, folder, kind, clean, body, kind === "drawing" ? describeScene(body) : null],
        conn,
      );
      // A project's first note is where reading starts, until the owner picks another.
      if (kind === "note")
        await query(
          `UPDATE projects SET main_note_id = ? WHERE id = ? AND main_note_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM documents WHERE project_id = ? AND kind = 'note' AND id <> ?)`,
          [id, projectId, projectId, id],
          conn,
        );
      await history.recordFirst({ id, kind }, { content: body, ...change }, conn);
      return id;
    });
  } catch (err) {
    throw duplicateTitle(err, clean);
  }
  await touchProject(projectId);
  changed(projectId, by, insertId, 1);
  return getDocument(insertId);
}

async function writeContent(doc, { content, preview = null, ...change }, conn) {
  const isDrawing = doc.kind === "drawing";
  // Without a new preview the old one would be wrong; the website draws a new one.
  await query(
    `UPDATE documents SET content = ?, preview = ?, drawing_text = ?, version = version + 1, updated_at = NOW()
     WHERE id = ?`,
    [content, isDrawing && typeof preview === "string" ? preview : null, isDrawing ? describeScene(content) : null, doc.id],
    conn,
  );
  await history.recordChange(doc, { content, ...change }, conn);
  await touchProject(doc.project_id, conn);
}

/**
 * Saves content. baseVersion is the version the caller started from; if
 * someone else (another tab, the AI) saved since, nothing is overwritten.
 * Without `change` ({ author, message }) it counts as the owner's autosave.
 */
export async function saveContent(id, { content, preview, baseVersion }, by, change) {
  if (!Number.isInteger(baseVersion)) throw badRequest("baseVersion is required");
  const doc = await transaction(async (conn) => {
    const doc = await findDocument(id, conn, true);
    checkContent(doc.kind, content);
    if (doc.version !== baseVersion)
      throw new HttpError(409, "This was changed somewhere else since you opened it", { version: doc.version });
    await writeContent(doc, { content, preview, ...(change ?? { autosave: true }) }, conn);
    return doc;
  });
  const version = baseVersion + 1;
  changed(doc.project_id, by, id, version);
  return { id, version };
}

/** Stores the picture of a drawing, unless the drawing changed in the meantime. */
export async function savePreview(id, { preview, version }, by) {
  if (typeof preview !== "string" || !Number.isInteger(version)) throw badRequest("preview and version are required");
  const doc = await findDocument(id);
  if (doc.kind !== "drawing") throw badRequest("Only drawings have a preview");
  const { affectedRows } = await query("UPDATE documents SET preview = ? WHERE id = ? AND version = ?", [preview, id, version]);
  if (affectedRows) changed(doc.project_id, by);
}

// ---------- history ----------

export async function listVersions(id) {
  await findDocument(id);
  return history.listVersions(id);
}

export async function getVersion(id, versionId) {
  const doc = await findDocument(id);
  const { content, author, message, created_at, saved_at } = await history.readVersion(doc, versionId);
  return { id: versionId, document_id: id, kind: doc.kind, title: doc.title, author, message, created_at, saved_at, content };
}

export async function nameVersion(id, versionId, name) {
  const message = typeof name === "string" ? name.trim() : "";
  if (!message) throw badRequest("Name can't be empty");
  if (message.length > 200) throw badRequest("Name can be at most 200 characters");
  await getVersion(id, versionId);
  await history.nameVersion(id, versionId, message);
}

/** Puts an old version back as a new one on top, so this can be undone too. */
export async function restoreVersion(id, versionId, by, { author } = {}) {
  const { doc, version } = await transaction(async (conn) => {
    const doc = await findDocument(id, conn, true);
    const old = await history.readVersion(doc, versionId, conn);
    if (old.content === doc.content) return { doc, version: doc.version };
    const when = old.saved_at.toISOString().slice(0, 16).replace("T", " ");
    const message = old.message ? `Restored “${old.message}”` : `Restored the version from ${when} UTC`;
    await writeContent(doc, { content: old.content, author, message }, conn);
    return { doc, version: doc.version + 1 };
  });
  if (version !== doc.version) changed(doc.project_id, by, id, version);
  return { id, version };
}

/** Renames and/or moves. A rename also updates every [[link]] in the project. */
export async function updateDocument(id, { title, folderId }, by, { author } = {}) {
  const touched = [];
  const projectId = await transaction(async (conn) => {
    const doc = await findDocument(id, conn, true);
    const nextTitle = title === undefined ? doc.title : cleanName(title);
    const nextFolder =
      folderId === undefined ? doc.folder_id : await assertFolderIn(doc.project_id, folderId, conn);
    try {
      await query("UPDATE documents SET title = ?, folder_id = ? WHERE id = ?", [nextTitle, nextFolder, id], conn);
    } catch (err) {
      throw duplicateTitle(err, nextTitle);
    }
    if (nextTitle !== doc.title) {
      const notes = await query(
        `SELECT id, kind, content, version, updated_at FROM documents
         WHERE project_id = ? AND kind = 'note' AND content LIKE '%[[%' FOR UPDATE`,
        [doc.project_id],
        conn,
      );
      for (const note of notes) {
        const content = note.content.replace(WIKILINK, (all, bang, target, heading = "", alias = "") =>
          sameTitle(target, doc.title) ? `${bang}[[${nextTitle}${heading}${alias}]]` : all,
        );
        if (content === note.content) continue;
        await query(
          "UPDATE documents SET content = ?, version = version + 1, updated_at = NOW() WHERE id = ?",
          [content, note.id],
          conn,
        );
        const message = `Updated links: “${doc.title}” is now “${nextTitle}”`;
        await history.recordChange(note, { content, author, message }, conn);
        touched.push({ id: note.id, version: note.version + 1 });
      }
    }
    await touchProject(doc.project_id, conn);
    return doc.project_id;
  });
  changed(projectId, by);
  // Link rewrites are news to every tab, including the one that renamed.
  for (const note of touched) changed(projectId, undefined, note.id, note.version);
  return getDocument(id);
}

export async function deleteDocument(id, by) {
  const doc = await findDocument(id);
  await query("DELETE FROM documents WHERE id = ?", [id]);
  await touchProject(doc.project_id);
  changed(doc.project_id, by);
}

export async function search(text, projectId = null) {
  const q = String(text ?? "").trim();
  if (!q) return [];
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await query(
    `SELECT d.id, d.project_id, p.name AS project, d.kind, d.title,
       IF(d.kind = 'note', d.content, COALESCE(d.drawing_text, '')) AS body
     FROM documents d JOIN projects p ON p.id = d.project_id
     WHERE (? IS NULL OR d.project_id = ?)
       AND (d.title LIKE ? OR IF(d.kind = 'note', d.content, COALESCE(d.drawing_text, '')) LIKE ?)
     ORDER BY (d.title LIKE ?) DESC, (p.archived_at IS NOT NULL), d.updated_at DESC
     LIMIT 30`,
    [projectId, projectId, like, like, like],
  );
  return rows.map(({ body, ...row }) => {
    const at = body.toLowerCase().indexOf(q.toLowerCase());
    const snippet = at < 0 ? "" : body.slice(Math.max(0, at - 40), at + q.length + 80).replace(/\s+/g, " ").trim();
    return { ...row, snippet };
  });
}

// ---------- images pasted into notes ----------

export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export async function createAttachment(projectId, mime, data) {
  if (!IMAGE_TYPES[mime]) throw badRequest("Only PNG, JPEG, GIF and WebP images can be added");
  if (!Buffer.isBuffer(data) || !data.length) throw badRequest("The image is empty");
  await getProject(projectId);
  const id = randomBytes(16).toString("hex");
  await query("INSERT INTO attachments (id, project_id, mime, data) VALUES (?, ?, ?, ?)", [id, projectId, mime, data]);
  return { id, url: `/api/attachments/${id}` };
}

export async function getAttachment(id) {
  const [row] = await query("SELECT * FROM attachments WHERE id = ?", [id]);
  if (!row) throw notFound("Image");
  return row;
}
