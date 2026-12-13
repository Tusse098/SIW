import { randomBytes } from "node:crypto";
import express from "express";
import { query } from "./db.js";
import { badRequest } from "./errors.js";
import { requireSession, sha256 } from "./auth.js";
import { exportDocument, exportProject } from "./export.js";
import * as store from "./store.js";

const id = (req, name = "id") => {
  const value = Number(req.params[name]);
  if (!Number.isSafeInteger(value) || value < 1) throw badRequest("Invalid id");
  return value;
};
const optionalId = (value) => {
  if (value === undefined || value === null) return value;
  if (!Number.isSafeInteger(value) || value < 1) throw badRequest("Invalid id");
  return value;
};
const tab = (req) => req.get("x-tab-id");

function download(res, { name, type, body }) {
  res.attachment(name);
  res.type(type);
  res.send(body);
}

export function apiRoutes() {
  const router = express.Router();
  router.use(requireSession);
  // Parsed only after the session check, so strangers can't post large bodies.
  router.use(express.json({ limit: "60mb" }));
  router.use((req, _res, next) => {
    req.body ??= {};
    next();
  });

  router.get("/projects", async (req, res) =>
    res.json(await store.listProjects({ archived: req.query.archived === "1" })),
  );
  router.post("/projects", async (req, res) => res.status(201).json(await store.createProject(req.body, tab(req))));
  router.get("/projects/:id", async (req, res) => res.json(await store.getProject(id(req))));
  router.patch("/projects/:id", async (req, res) =>
    res.json(await store.updateProject(id(req), req.body, tab(req))),
  );
  router.get("/projects/:id/links", async (req, res) => res.json(await store.getLinks(id(req))));
  router.get("/projects/:id/export", async (req, res) => download(res, await exportProject(id(req))));

  router.post("/projects/:id/folders", async (req, res) =>
    res.status(201).json(
      await store.createFolder(id(req), { name: req.body.name, parentId: optionalId(req.body.parentId) }, tab(req)),
    ),
  );
  router.patch("/folders/:id", async (req, res) =>
    res.json(
      await store.updateFolder(id(req), { name: req.body.name, parentId: optionalId(req.body.parentId) }, tab(req)),
    ),
  );
  router.delete("/folders/:id", async (req, res) => {
    await store.deleteFolder(id(req), tab(req));
    res.json({ ok: true });
  });

  router.post("/projects/:id/documents", async (req, res) => {
    const { kind, title, content, folderId } = req.body;
    res
      .status(201)
      .json(await store.createDocument(id(req), { kind, title, content, folderId: optionalId(folderId) }, tab(req)));
  });
  router.get("/documents/:id", async (req, res) => res.json(await store.getDocument(id(req))));
  router.put("/documents/:id/content", async (req, res) =>
    res.json(await store.saveContent(id(req), req.body, tab(req))),
  );
  router.patch("/documents/:id", async (req, res) =>
    res.json(
      await store.updateDocument(
        id(req),
        { title: req.body.title, folderId: optionalId(req.body.folderId) },
        tab(req),
      ),
    ),
  );
  router.delete("/documents/:id", async (req, res) => {
    await store.deleteDocument(id(req), tab(req));
    res.json({ ok: true });
  });
  router.get("/documents/:id/download", async (req, res) => download(res, await exportDocument(id(req))));
  router.get("/documents/:id/preview.svg", async (req, res) => {
    const svg = await store.getPreview(id(req));
    if (!svg) return res.status(404).end();
    // An SVG opened directly is a page. Never let it run anything.
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox",
    );
    res.set("Cache-Control", "private, no-cache");
    res.type("image/svg+xml").send(svg);
  });

  router.put("/documents/:id/preview", async (req, res) => {
    await store.savePreview(id(req), req.body, tab(req));
    res.json({ ok: true });
  });

  router.get("/documents/:id/versions", async (req, res) => res.json(await store.listVersions(id(req))));
  router.get("/documents/:id/versions/:version", async (req, res) =>
    res.json(await store.getVersion(id(req), id(req, "version"))),
  );
  router.patch("/documents/:id/versions/:version", async (req, res) => {
    await store.nameVersion(id(req), id(req, "version"), req.body.name);
    res.json({ ok: true });
  });
  router.post("/documents/:id/versions/:version/restore", async (req, res) =>
    res.json(await store.restoreVersion(id(req), id(req, "version"), tab(req))),
  );

  router.post(
    "/projects/:id/attachments",
    express.raw({ type: Object.keys(store.IMAGE_TYPES), limit: "20mb" }),
    async (req, res) =>
      res.status(201).json(await store.createAttachment(id(req), req.get("content-type"), req.body)),
  );
  router.get("/attachments/:id", async (req, res) => {
    const image = await store.getAttachment(req.params.id);
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.type(image.mime).send(image.data);
  });

  router.get("/search", async (req, res) => {
    const project = Number(req.query.project);
    res.json(await store.search(req.query.q, Number.isSafeInteger(project) && project > 0 ? project : null));
  });

  router.get("/tokens", async (_req, res) =>
    res.json(await query("SELECT id, name, can_write, created_at, last_used_at FROM access_tokens ORDER BY id")),
  );
  router.post("/tokens", async (req, res) => {
    const name = String(req.body.name ?? "").trim().slice(0, 100);
    if (!name) throw badRequest("Give the token a name");
    const token = `ideas_${randomBytes(32).toString("base64url")}`;
    await query("INSERT INTO access_tokens (name, token_hash, can_write) VALUES (?, ?, ?)", [
      name,
      sha256(token),
      req.body.canWrite === true ? 1 : 0,
    ]);
    res.status(201).json({ token });
  });
  router.delete("/tokens/:id", async (req, res) => {
    await query("DELETE FROM access_tokens WHERE id = ?", [id(req)]);
    res.json({ ok: true });
  });

  // Live updates, so edits from other tabs and the AI show up immediately.
  router.get("/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const send = (change) => res.write(`data: ${JSON.stringify(change)}\n\n`);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    store.events.on("change", send);
    req.on("close", () => {
      clearInterval(ping);
      store.events.off("change", send);
    });
  });

  return router;
}
