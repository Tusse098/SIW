import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { query } from "./db.js";
import { sha256 } from "./auth.js";
import { HttpError, badRequest } from "./errors.js";
import * as store from "./store.js";
import { COLORS, SHAPES, buildScene, editScene, outlineScene } from "./diagram.js";

async function authenticate(req) {
  const token = /^Bearer (.+)$/i.exec(req.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const hash = sha256(token);
  const [row] = await query("SELECT id, name, can_write FROM access_tokens WHERE token_hash = ?", [hash]);
  if (!row) return null;
  await query("UPDATE access_tokens SET last_used_at = UTC_TIMESTAMP() WHERE id = ?", [row.id]);
  return { canWrite: Boolean(row.can_write), author: row.name };
}

const ID = z.number().int().positive();
const LINKS =
  "Content is Markdown. Link to another note or drawing in the same project with [[Title]], " +
  "and show a drawing inline with ![[Drawing title]]. Reading starts at the project's main note and follows links, " +
  "so link every new note from the main note or from a note that can be reached from it.";

const MESSAGE = z.string().max(200).optional().describe("What you changed and why, in a few words, like a commit message");
const TITLE = "Titles are unique within a project, across notes and drawings.";

const PART = z.string().regex(/^[\w-]{1,64}$/);
const COORDINATE = z.number().min(-100_000).max(100_000);
const SIZE = z.number().min(10).max(5000);
const LABEL = z.string().max(2000);
const shapes = z.array(
  z.object({
    id: PART.describe("Your own short name for it, such as api-server; arrows and later edits refer to it"),
    type: z.enum(SHAPES).default("rectangle"),
    label: LABEL.optional(),
    color: z.enum(COLORS).optional(),
    x: COORDINATE.optional(),
    y: COORDINATE.optional(),
    width: SIZE.optional(),
    height: SIZE.optional(),
  }),
).max(300);
const arrows = z.array(
  z.object({
    id: PART.optional(),
    from: PART.describe("id of a shape"),
    to: PART.describe("id of a shape"),
    label: LABEL.optional(),
    color: z.enum(COLORS).optional(),
    dashed: z.boolean().optional(),
  }),
).max(500);
const DIRECTION = z.enum(["down", "right"]).default("down").describe("Which way the arrows flow in the automatic layout");

function buildServer({ canWrite, author }) {
  const server = new McpServer({ name: "silly-ideas", version: "1.0.0" });

  const tool = (name, { write = false, overwrites = false, ...definition }, run) => {
    if (write && !canWrite) return;
    server.registerTool(
      name,
      { ...definition, annotations: { readOnlyHint: !write, destructiveHint: overwrites, openWorldHint: false } },
      async (args) => {
        try {
          const result = await run(args);
          return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] };
        } catch (err) {
          if (!(err instanceof HttpError)) {
            console.error(err);
            err = new Error("Something went wrong on the server");
          }
          return { isError: true, content: [{ type: "text", text: err.message }] };
        }
      },
    );
  };

  const summary = ({ id, project_id, title, version }) => ({ id, project_id, title, version });

  tool(
    "list_projects",
    {
      description: "List the owner's project ideas with their descriptions. Archived ones are listed separately.",
      inputSchema: { archived: z.boolean().default(false) },
    },
    ({ archived }) => store.listProjects({ archived }),
  );

  tool(
    "get_project",
    {
      description:
        "Get one project: its description, every note and drawing with ids and folder paths, main_note_id (the note where reading starts), " +
        "and links (which document links to which, as [from id, to id]).",
      inputSchema: { project_id: ID },
    },
    async ({ project_id }) => {
      const { folders, documents, ...project } = await store.getProject(project_id);
      return {
        ...project,
        folders: folders.map((f) => store.folderPath(folders, f.id)),
        documents: documents.map(({ folder_id, has_preview, ...d }) => ({ ...d, folder: store.folderPath(folders, folder_id) })),
        links: await store.getLinks(project_id),
      };
    },
  );

  tool(
    "read_document",
    {
      description:
        "Read a note as Markdown, or a drawing as its labels and connections plus an outline with the id and position of every part. " +
        "Also returns backlinks. With version_id (from list_versions) it reads that old version instead.",
      inputSchema: { document_id: ID, version_id: ID.optional() },
    },
    async ({ document_id, version_id }) => {
      const doc = version_id ? await store.getVersion(document_id, version_id) : await store.getDocument(document_id);
      if (doc.kind === "note") return { ...doc, description: undefined };
      const { content, description, ...rest } = doc;
      return { ...rest, description: description || undefined, outline: outlineScene(JSON.parse(content)) };
    },
  );

  tool(
    "list_versions",
    {
      description: "List the saved versions of a note or drawing, newest first: who changed it, when, and why. The newest is the current content.",
      inputSchema: { document_id: ID },
    },
    async ({ document_id }) =>
      (await store.listVersions(document_id)).map(({ author, ...v }) => ({ ...v, author: author ?? "the owner" })),
  );

  tool(
    "search",
    {
      description: "Find notes and drawings by title or text, in all projects or just one.",
      inputSchema: { query: z.string().min(1), project_id: ID.optional() },
    },
    ({ query, project_id }) => store.search(query, project_id ?? null),
  );

  tool(
    "create_project",
    {
      write: true,
      description: "Create a new project idea.",
      inputSchema: { name: z.string(), description: z.string().default("") },
    },
    (args) => store.createProject(args),
  );

  tool(
    "set_main_note",
    {
      write: true,
      overwrites: true,
      description: "Choose the note a project opens with. A project's first note becomes it automatically.",
      inputSchema: { project_id: ID, document_id: ID },
    },
    async ({ project_id, document_id }) => {
      const { main_note_id } = await store.updateProject(project_id, { mainNoteId: document_id });
      return { project_id, main_note_id };
    },
  );

  tool(
    "create_note",
    {
      write: true,
      description: `Create a note. ${LINKS} Missing folders are created. ${TITLE}`,
      inputSchema: {
        project_id: ID,
        title: z.string().describe('Shown as the heading, so don\'t repeat it as a "# Title" in the content'),
        content: z.string(),
        folder: z.string().optional().describe('Folder path, such as "Docs/API"'),
      },
    },
    async ({ project_id, title, content, folder }) => {
      store.cleanName(title);
      await store.getProject(project_id);
      const folderId = await store.ensureFolderPath(project_id, folder);
      return summary(await store.createDocument(project_id, { kind: "note", title, content, folderId }, undefined, { author }));
    },
  );

  tool(
    "create_drawing",
    {
      write: true,
      description:
        "Create a diagram the owner can edit by hand in Excalidraw. Give shapes and the arrows between them; leave out x, y, width and height " +
        `to have it laid out for you, which is usually best. ${TITLE} Show it in a note with ![[Title]].`,
      inputSchema: {
        project_id: ID,
        title: z.string(),
        folder: z.string().optional().describe('Folder path, such as "Docs/API"'),
        direction: DIRECTION,
        shapes: shapes.min(1),
        arrows: arrows.default([]),
      },
    },
    async ({ project_id, title, folder, ...spec }) => {
      store.cleanName(title);
      await store.getProject(project_id);
      const scene = buildScene(spec);
      const folderId = await store.ensureFolderPath(project_id, folder);
      const content = JSON.stringify(scene);
      const doc = await store.createDocument(project_id, { kind: "drawing", title, content, folderId }, undefined, { author });
      return { ...summary(doc), outline: outlineScene(scene) };
    },
  );

  const noteForEditing = async (id) => {
    const doc = await store.getDocument(id);
    if (doc.kind !== "note") throw badRequest("That is a drawing; use edit_drawing");
    return doc;
  };

  tool(
    "edit_note",
    {
      write: true,
      overwrites: true,
      description: "Change part of a note by replacing text that appears in it exactly once.",
      inputSchema: { document_id: ID, old_text: z.string().min(1), new_text: z.string(), message: MESSAGE },
    },
    async ({ document_id, old_text, new_text, message }) => {
      const doc = await noteForEditing(document_id);
      const found = doc.content.split(old_text).length - 1;
      if (found !== 1) throw badRequest(`old_text appears ${found} times in the note; it must appear exactly once`);
      const content = doc.content.replace(old_text, () => new_text);
      return store.saveContent(document_id, { content, baseVersion: doc.version }, undefined, { author, message });
    },
  );

  tool(
    "replace_note",
    {
      write: true,
      overwrites: true,
      description: `Replace a note's whole content. Pass the version from read_document; the call fails if the note has changed since. ${LINKS}`,
      inputSchema: { document_id: ID, version: ID, content: z.string(), message: MESSAGE },
    },
    async ({ document_id, version, content, message }) => {
      await noteForEditing(document_id);
      return store.saveContent(document_id, { content, baseVersion: version }, undefined, { author, message });
    },
  );

  tool(
    "edit_drawing",
    {
      write: true,
      overwrites: true,
      description:
        "Change a drawing. Read it first for the ids. Only what you name changes; the rest, including anything drawn by hand, stays as it is. " +
        "Moving or resizing a shape takes its label and arrows along. Removing a shape removes its arrows. New shapes without x and y go below the drawing.",
      inputSchema: {
        document_id: ID,
        message: MESSAGE,
        remove: z.array(z.string()).max(500).default([]).describe("ids of shapes, arrows or anything else in the outline"),
        update: z
          .array(
            z.object({
              id: z.string(),
              label: LABEL.optional(),
              color: z.enum(COLORS).optional(),
              x: COORDINATE.optional(),
              y: COORDINATE.optional(),
              width: SIZE.optional(),
              height: SIZE.optional(),
            }),
          )
          .max(500)
          .default([]),
        add_shapes: shapes.default([]),
        add_arrows: arrows.default([]),
        direction: DIRECTION,
      },
    },
    async ({ document_id, message, add_shapes, add_arrows, ...changes }) => {
      if (![add_shapes, add_arrows, changes.remove, changes.update].some((list) => list.length))
        throw badRequest("Nothing to change: give remove, update, add_shapes or add_arrows");
      const doc = await store.getDocument(document_id);
      if (doc.kind !== "drawing") throw badRequest("That is a note; use edit_note");
      const scene = editScene(JSON.parse(doc.content), { ...changes, shapes: add_shapes, arrows: add_arrows });
      const saved = await store.saveContent(
        document_id, { content: JSON.stringify(scene), baseVersion: doc.version }, undefined, { author, message },
      );
      return { ...saved, outline: outlineScene(scene) };
    },
  );

  tool(
    "restore_version",
    {
      write: true,
      overwrites: true,
      description: "Put an old version of a note or drawing back. It becomes a new version on top, so nothing is lost.",
      inputSchema: { document_id: ID, version_id: ID },
    },
    ({ document_id, version_id }) => store.restoreVersion(document_id, version_id, undefined, { author }),
  );

  return server;
}

export function mcpRoutes() {
  const router = express.Router();
  router.post("/", async (req, res, next) => {
    const access = await authenticate(req);
    if (!access) {
      return res
        .status(401)
        .set("WWW-Authenticate", "Bearer")
        .json({ jsonrpc: "2.0", error: { code: -32001, message: "Invalid or missing access token" }, id: null });
    }
    req.access = access;
    next();
  }, express.json({ limit: "10mb" }), async (req, res) => {
    // Stateless: a fresh server per request, so there are no sessions to keep.
    const server = buildServer(req.access);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  router.all("/", (_req, res) => res.status(405).set("Allow", "POST").end());
  return router;
}

/**
 * The AI window's private way in: MCP over a Unix socket that is mounted into
 * its container. Reaching the socket is the permission, so there is no token.
 */
export function listenForClaude(socketPath) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  fs.rmSync(socketPath, { force: true });
  const listener = net.createServer(async (socket) => {
    const server = buildServer({ canWrite: true, author: "Claude" });
    socket.on("error", () => {});
    socket.on("close", () => server.close());
    await server.connect(new StdioServerTransport(socket, socket));
  });
  listener.listen(socketPath);
  return listener;
}
