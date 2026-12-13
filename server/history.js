// Every note and drawing keeps its old versions, like commits. Each version is a
// full compressed copy, and the newest one always equals the current content.
// Only store.js writes here, inside the transaction that changes the document.
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { query } from "./db.js";
import { notFound } from "./errors.js";

const deflate = promisify(zlib.deflateRaw);
const inflate = promisify(zlib.inflateRaw);

// Autosaves within this long of each other's first become one version.
const GROUP_MINUTES = 10;

// Pictures inside a drawing can be megabytes, so they are stored once per
// drawing and versions only refer to them.
const STORED = /"stored:([0-9a-f]{64})"/g;

async function pack(doc, content, conn) {
  if (doc.kind === "drawing")
    for (const file of Object.values(JSON.parse(content).files ?? {})) {
      if (typeof file?.dataURL !== "string" || !file.dataURL.startsWith("data:")) continue;
      const hash = createHash("sha256").update(file.dataURL).digest("hex");
      await query("INSERT IGNORE INTO drawing_files (document_id, hash, data) VALUES (?, ?, ?)", [doc.id, hash, file.dataURL], conn);
      content = content.replaceAll(`"${file.dataURL}"`, `"stored:${hash}"`);
    }
  return deflate(content);
}

async function unpack(doc, data, conn) {
  const content = (await inflate(data)).toString();
  if (doc.kind !== "drawing" || !content.includes('"stored:')) return content;
  const files = await query("SELECT hash, data FROM drawing_files WHERE document_id = ?", [doc.id], conn);
  const byHash = new Map(files.map((f) => [f.hash, f.data]));
  return content.replace(STORED, (all, hash) => (byHash.has(hash) ? `"${byHash.get(hash)}"` : all));
}

const insert = async (doc, { content, author = null, message = null, at = null }, conn) =>
  query(
    `INSERT INTO document_versions (document_id, author, message, content, created_at, saved_at)
     VALUES (?, ?, ?, ?, COALESCE(?, NOW()), COALESCE(?, NOW()))`,
    [doc.id, author, message?.trim().slice(0, 200) || null, await pack(doc, content, conn), at, at],
    conn,
  );

/**
 * Records that `doc` (the locked row as it was) now has `content`.
 * author: null for the owner, otherwise the AI client's name.
 * autosave: may be merged into the owner's own recent, unnamed version.
 */
export async function recordChange(doc, { content, author, message, autosave = false }, conn) {
  if (content === doc.content) return;
  const [latest] = await query(
    `SELECT id, author IS NULL AND message IS NULL AND created_at > NOW() - INTERVAL ${GROUP_MINUTES} MINUTE AS open
     FROM document_versions WHERE document_id = ? ORDER BY id DESC LIMIT 1`,
    [doc.id],
    conn,
  );
  // Written before history existed: keep what is about to be replaced.
  if (!latest) await insert(doc, { content: doc.content, message: "Before history was added", at: doc.updated_at }, conn);
  if (autosave && latest?.open)
    await query(
      "UPDATE document_versions SET content = ?, saved_at = NOW() WHERE id = ?",
      [await pack(doc, content, conn), latest.id],
      conn,
    );
  else await insert(doc, { content, author, message }, conn);
}

export const recordFirst = insert;

export const listVersions = (documentId) =>
  query(
    "SELECT id, author, message, created_at, saved_at FROM document_versions WHERE document_id = ? ORDER BY id DESC",
    [documentId],
  );

export async function readVersion(doc, versionId, conn) {
  const [row] = await query(
    "SELECT * FROM document_versions WHERE id = ? AND document_id = ?",
    [versionId, doc.id],
    conn,
  );
  if (!row) throw notFound("Version");
  return { ...row, content: await unpack(doc, row.content, conn) };
}

export const nameVersion = (documentId, versionId, message) =>
  query("UPDATE document_versions SET message = ? WHERE id = ? AND document_id = ?", [message, versionId, documentId]);
