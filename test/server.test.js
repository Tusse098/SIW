// Runs the real server against a throwaway `ideas_test` database.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import mysql from "mysql2/promise";
import { unzipSync, strFromU8 } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = 3299;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = `http://localhost:${PORT}`;
const SESSION = "test-session";
let server, root, setupCode;

async function call(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      origin: ORIGIN,
      cookie: `ideas_session=${SESSION}`,
      ...(body !== undefined && { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const ok = async (...args) => {
  const res = await call(...args);
  assert.ok(res.status < 300, `${args[0]} ${args[1]} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
async function mcp(token) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

before(async () => {
  const { DB_HOST, DB_PORT, DB_USER, DB_ROOT_PASSWORD } = process.env;
  root = await mysql.createConnection({ host: DB_HOST, port: DB_PORT, user: "root", password: DB_ROOT_PASSWORD, allowPublicKeyRetrieval: true });
  await root.query("DROP DATABASE IF EXISTS ideas_test");
  await root.query("CREATE DATABASE ideas_test");
  await root.query("GRANT ALL ON ideas_test.* TO ?@'%'", [DB_USER]);
  server = spawn(process.execPath, ["server/index.js"], {
    env: { ...process.env, DB_NAME: "ideas_test", HOST: "127.0.0.1", PORT, ORIGIN, DATA_DIR: "data/test", CLAUDE_IMAGE: "none" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    let out = "";
    server.stdout.on("data", (chunk) => {
      out += chunk;
      setupCode = /Setup code: (\w+)/.exec(out)?.[1];
      if (setupCode) resolve();
    });
    server.on("exit", () => reject(new Error("server exited")));
  });
  await root.query("INSERT INTO ideas_test.sessions VALUES (?, UTC_TIMESTAMP() + INTERVAL 1 DAY)", [
    createHash("sha256").update(SESSION).digest("hex"),
  ]);
});
after(async () => {
  server?.kill();
  await root?.query("DROP DATABASE IF EXISTS ideas_test");
  await root?.end();
});

test("strangers are kept out", async () => {
  const anon = { cookie: "" };
  for (const path of ["/api/projects", "/api/search?q=a", "/api/events", "/api/tokens", "/api/auth/passkeys"])
    assert.equal((await call("GET", path, undefined, anon)).status, 401, path);
  assert.equal((await call("POST", "/api/projects", { name: "x" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("POST", "/api/auth/register/options", { setupCode: "nope" }, anon)).status, 403);
  assert.equal((await call("POST", "/api/auth/register/options", { setupCode }, anon)).status, 200);
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", body: "{}" })).status, 401);
});

test("terminal socket needs a session and the right origin", async () => {
  const { default: WebSocket } = await import("ws");
  const { id } = await ok("POST", "/api/projects", { name: "Terminal" });
  const open = (headers) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/terminal?room=${id}`, { headers });
      ws.on("open", () => (ws.close(), resolve("open")));
      ws.on("unexpected-response", (_r, res) => resolve(res.statusCode));
      ws.on("error", () => {});
    });
  const cookie = `ideas_session=${SESSION}`;
  assert.equal(await open({ origin: ORIGIN }), 401);
  assert.equal(await open({ origin: "https://evil.example", cookie }), 403);
  assert.equal(await open({ cookie }), 403);
  assert.equal(await open({ origin: ORIGIN, cookie }), "open");
});

test("projects can be created, edited, archived and restored", async () => {
  const p = await ok("POST", "/api/projects", { name: "Robot åäö 🤖" });
  await ok("PATCH", `/api/projects/${p.id}`, { description: "Beep" });
  await ok("PATCH", `/api/projects/${p.id}`, { archived: true });
  const has = async (path) => (await ok("GET", path)).some((x) => x.id === p.id && x.name === "Robot åäö 🤖");
  assert.equal(await has("/api/projects"), false);
  assert.equal(await has("/api/projects?archived=1"), true);
  const back = await ok("PATCH", `/api/projects/${p.id}`, { archived: false });
  assert.equal(back.description, "Beep");
  assert.equal(await has("/api/projects"), true);
  assert.equal((await call("POST", "/api/projects", { name: " " })).status, 400);
});

test("stale saves are refused and renames update links", async () => {
  const p = await ok("POST", "/api/projects", { name: "Links" });
  const docs = `/api/projects/${p.id}/documents`;
  const a = await ok("POST", docs, { kind: "note", title: "Alpha" });
  const b = await ok("POST", docs, { kind: "note", title: "Beta", content: "See [[alpha]], [[Alpha#Part|it]], [[Alphabet]]" });
  const save = (baseVersion, content) => call("PUT", `/api/documents/${a.id}/content`, { content, baseVersion });
  assert.equal((await save(1, "one")).status, 200);
  assert.deepEqual([(await save(1, "two")).status, (await ok("GET", `/api/documents/${a.id}`)).content], [409, "one"]);
  assert.equal((await call("POST", docs, { kind: "drawing", title: "ALPHA" })).status, 409);
  assert.equal((await call("POST", docs, { kind: "note", title: "../x" })).status, 400);
  const renamed = await ok("PATCH", `/api/documents/${a.id}`, { title: "Gamma $&" });
  assert.deepEqual(renamed.backlinks, [{ id: b.id, title: "Beta" }]);
  const beta = await ok("GET", `/api/documents/${b.id}`);
  assert.equal(beta.content, "See [[Gamma $&]], [[Gamma $&#Part|it]], [[Alphabet]]");
  assert.equal(beta.version, 2);
});

test("folders nest, refuse cycles, and keep their contents when deleted", async () => {
  const p = await ok("POST", "/api/projects", { name: "Folders" });
  const folders = `/api/projects/${p.id}/folders`;
  const outer = await ok("POST", folders, { name: "Outer" });
  const inner = await ok("POST", folders, { name: "Inner", parentId: outer.id });
  assert.equal((await call("POST", folders, { name: "inner", parentId: outer.id })).status, 409);
  assert.equal((await call("PATCH", `/api/folders/${outer.id}`, { parentId: inner.id })).status, 400);
  const other = await ok("POST", "/api/projects", { name: "Other" });
  assert.equal((await call("POST", `/api/projects/${other.id}/folders`, { name: "x", parentId: outer.id })).status, 400);
  const note = await ok("POST", `/api/projects/${p.id}/documents`, { kind: "note", title: "N", folderId: inner.id });
  await ok("DELETE", `/api/folders/${inner.id}`);
  assert.equal((await ok("GET", `/api/documents/${note.id}`)).folder_id, outer.id);
});

test("export is an Obsidian-ready vault", async () => {
  const p = await ok("POST", "/api/projects", { name: "Export: me", description: "Hello" });
  const folder = await ok("POST", `/api/projects/${p.id}/folders`, { name: "Docs" });
  const scene = {
    type: "excalidraw",
    elements: [
      { id: "a", type: "rectangle" }, { id: "b", type: "rectangle" },
      { id: "t1", type: "text", text: "Client", containerId: "a" },
      { id: "t2", type: "text", text: "Server", containerId: "b" },
      { id: "r", type: "arrow", startBinding: { elementId: "a" }, endBinding: { elementId: "b" } },
    ],
  };
  const drawing = await ok("POST", `/api/projects/${p.id}/documents`, { kind: "drawing", title: "Flow" });
  await ok("PUT", `/api/documents/${drawing.id}/content`, { content: JSON.stringify(scene), preview: "<svg/>", baseVersion: 1 });
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const upload = await fetch(`${BASE}/api/projects/${p.id}/attachments`, {
    method: "POST",
    headers: { origin: ORIGIN, cookie: `ideas_session=${SESSION}`, "content-type": "image/png" },
    body: png,
  }).then((r) => r.json());
  await ok("POST", `/api/projects/${p.id}/documents`, {
    kind: "note", title: "Plan", folderId: folder.id, content: `![[flow]] [[Flow]] ![](${upload.url})`,
  });
  const files = unzipSync(await ok("GET", `/api/projects/${p.id}/export`));
  assert.equal(
    strFromU8(files["Export- me/Docs/Plan.md"]),
    `![[Flow.svg]] ![[Flow.svg]] ![](../attachments/${upload.id}.png)`,
  );
  assert.deepEqual(Buffer.from(files[`Export- me/attachments/${upload.id}.png`]), png);
  assert.ok(files["Export- me/Flow.excalidraw"] && files["Export- me/Flow.svg"] && files["Export- me/README.md"]);
  assert.match((await ok("GET", `/api/documents/${drawing.id}`)).description, /Client -> Server/);
  assert.equal((await ok("GET", `/api/search?q=server&project=${p.id}`))[0].id, drawing.id);
});

test("MCP tokens are read-only unless allowed to write, and can be revoked", async () => {
  const p = await ok("POST", "/api/projects", { name: "MCP" });
  const reader = await mcp((await ok("POST", "/api/tokens", { name: "r" })).token);
  const writerToken = (await ok("POST", "/api/tokens", { name: "w", canWrite: true })).token;
  const writer = await mcp(writerToken);
  const names = async (c) => (await c.listTools()).tools.map((t) => t.name);
  assert.deepEqual(await names(reader), ["list_projects", "get_project", "read_document", "list_versions", "search"]);
  const run = async (name, args) => {
    const res = await writer.callTool({ name, arguments: args });
    return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
  };
  const note = await run("create_note", { project_id: p.id, title: "API", content: "Old text", folder: "Docs/Deep" });
  assert.equal((await run("get_project", { project_id: p.id })).documents[0].folder, "Docs/Deep");
  await run("edit_note", { document_id: note.id, old_text: "Old", new_text: "New $&" });
  assert.equal((await run("read_document", { document_id: note.id })).content, "New $& text");
  assert.match((await run("replace_note", { document_id: note.id, version: 1, content: "x" })).error, /changed/);
  const denied = await reader.callTool({ name: "create_note", arguments: { project_id: p.id, title: "No", content: "" } });
  assert.equal(denied.isError, true);
  for (const t of await ok("GET", "/api/tokens")) await ok("DELETE", `/api/tokens/${t.id}`);
  await assert.rejects(mcp(writerToken));
});

test("history groups autosaves, keeps every named and restored version, and stays per document", async () => {
  const p = await ok("POST", "/api/projects", { name: "History" });
  const docs = `/api/projects/${p.id}/documents`;
  const doc = await ok("POST", docs, { kind: "note", title: "Log", content: "start" });
  const other = await ok("POST", docs, { kind: "note", title: "Other", content: "See [[Log]]" });
  const path = `/api/documents/${doc.id}`;
  const versions = () => ok("GET", `${path}/versions`);
  let version = 1;
  const save = async (content) => ({ version } = await ok("PUT", `${path}/content`, { content, baseVersion: version }));

  await save("one");
  await save("two");
  let list = await versions();
  assert.equal(list.length, 1, "autosaves share a version");
  const [first] = list;
  assert.equal((await ok("GET", `${path}/versions/${first.id}`)).content, "two");

  await ok("PATCH", `${path}/versions/${first.id}`, { name: "Good one" });
  await save("three");
  assert.equal((await versions()).length, 2, "a named version is left alone");
  await root.query("UPDATE ideas_test.document_versions SET created_at = NOW() - INTERVAL 11 MINUTE WHERE document_id = ?", [doc.id]);
  await save("four");
  await save("four");
  assert.equal((await versions()).length, 3, "later edits start a new version, identical saves don't");

  const before = (await versions()).length;
  assert.equal((await call("PUT", `${path}/content`, { content: "stale", baseVersion: 1 })).status, 409);
  assert.equal((await versions()).length, before);

  ({ version } = await ok("POST", `${path}/versions/${first.id}/restore`));
  list = await versions();
  assert.equal((await ok("GET", path)).content, "two");
  assert.equal(list[0].message, "Restored “Good one”");
  assert.equal((await ok("GET", `${path}/versions/${list[1].id}`)).content, "four");
  await ok("POST", `${path}/versions/${first.id}/restore`);
  assert.equal((await versions()).length, list.length, "restoring the current content does nothing");

  for (const [method, suffix, body] of [["GET", ""], ["PATCH", "", { name: "x" }], ["POST", "/restore"]])
    assert.equal((await call(method, `/api/documents/${other.id}/versions/${first.id}${suffix}`, body)).status, 404);
  assert.equal((await call("GET", `${path}/versions`, undefined, { cookie: "" })).status, 401);

  await ok("PATCH", path, { title: "Journal" });
  list = await ok("GET", `/api/documents/${other.id}/versions`);
  assert.deepEqual(list.map((v) => v.message), ["Updated links: “Log” is now “Journal”", null]);

  // As if it was written before history existed.
  await root.query("DELETE FROM ideas_test.document_versions WHERE document_id = ?", [doc.id]);
  await save("new");
  list = await versions();
  assert.deepEqual(list.map((v) => v.message), [null, "Before history was added"]);
  assert.equal((await ok("GET", `${path}/versions/${list[1].id}`)).content, "two");

  await ok("DELETE", path);
  const [[{ n }]] = await root.query("SELECT COUNT(*) AS n FROM ideas_test.document_versions WHERE document_id = ?", [doc.id]);
  assert.equal(n, 0);
});

test("pictures in drawings are stored once, and restore exactly", async () => {
  const p = await ok("POST", "/api/projects", { name: "Pictures" });
  const scene = (x) => JSON.stringify({ type: "excalidraw", elements: [{ id: "i", type: "image", fileId: "f", x }], files: { f: { id: "f", dataURL: "data:image/png;base64,QUJD".repeat(2000), mimeType: "image/png" } } }, null, 2);
  const doc = await ok("POST", `/api/projects/${p.id}/documents`, { kind: "drawing", title: "Pic", content: scene(0) });
  const path = `/api/documents/${doc.id}`;
  const [first] = await ok("GET", `${path}/versions`);
  await ok("PATCH", `${path}/versions/${first.id}`, { name: "a" });
  await ok("PUT", `${path}/content`, { content: scene(1), preview: "<svg/>", baseVersion: 1 });
  const [[files]] = await root.query("SELECT COUNT(*) AS n FROM ideas_test.drawing_files WHERE document_id = ?", [doc.id]);
  const [[size]] = await root.query("SELECT MAX(LENGTH(content)) AS n FROM ideas_test.document_versions WHERE document_id = ?", [doc.id]);
  assert.equal(files.n, 1);
  assert.ok(size.n < 500, `${size.n} bytes`);
  await ok("POST", `${path}/versions/${first.id}/restore`);
  assert.equal((await ok("GET", path)).content, scene(0));

  // The old picture is gone; a new one only counts for the drawing it was made from.
  assert.equal((await call("GET", `${path}/preview.svg`)).status, 404);
  await ok("PUT", `${path}/preview`, { preview: "<svg>stale</svg>", version: 2 });
  assert.equal((await call("GET", `${path}/preview.svg`)).status, 404);
  await ok("PUT", `${path}/preview`, { preview: "<svg>new</svg>", version: 3 });
  assert.equal((await call("GET", `${path}/preview.svg`)).status, 200);
});

test("an AI can draw, edit, and go back", async () => {
  const p = await ok("POST", "/api/projects", { name: "Diagrams" });
  const { token } = await ok("POST", "/api/tokens", { name: "Robot", canWrite: true });
  const client = await mcp(token);
  const run = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
  };
  const made = await run("create_drawing", {
    project_id: p.id, title: "Flow", folder: "Docs",
    shapes: [{ id: "web", label: "Website", color: "blue" }, { id: "api", label: "API" }, { id: "db", type: "ellipse", label: "Database" }],
    arrows: [{ id: "a1", from: "web", to: "api", label: "JSON" }, { id: "a2", from: "api", to: "db" }],
  });
  const read = async () => JSON.parse((await ok("GET", `/api/documents/${made.id}`)).content);
  let scene = await read();
  const get = (id) => scene.elements.find((el) => el.id === id);
  const checkLinks = () => {
    for (const a of scene.elements.filter((el) => el.type === "arrow"))
      for (const end of [a.startBinding, a.endBinding])
        assert.ok(get(end.elementId).boundElements.some((b) => b.id === a.id), `${a.id} is tied to ${end.elementId}`);
    for (const el of scene.elements) {
      for (const b of el.boundElements ?? []) assert.ok(get(b.id), `${el.id} refers to a missing ${b.id}`);
      if (el.containerId) assert.ok(get(el.containerId));
    }
  };
  checkLinks();
  assert.ok(get("web").y + get("web").height < get("api").y && get("api").y + get("api").height < get("db").y, "laid out downwards");

  // The owner adds a scribble; the AI's edit must leave it alone.
  const scribble = { id: "pen", type: "freedraw", x: 400, y: 5, width: 30, height: 30, points: [[0, 0], [30, 30]], custom: { keep: true } };
  scene.elements.push(scribble);
  await ok("PUT", `/api/documents/${made.id}/content`, { content: JSON.stringify(scene), preview: "<svg/>", baseVersion: 1 });
  const arrowBefore = get("a2").points;
  await run("edit_drawing", {
    document_id: made.id, message: "Move the API, add a cache",
    update: [{ id: "api", x: 500, label: "Public API" }], remove: ["web"],
    add_shapes: [{ id: "cache", label: "Cache" }], add_arrows: [{ from: "api", to: "cache" }],
  });
  scene = await read();
  checkLinks();
  assert.deepEqual(get("pen"), scribble);
  assert.equal(get("web") ?? get("a1"), undefined);
  assert.equal(get("api").x, 500);
  assert.notDeepEqual(get("a2").points, arrowBefore);
  assert.ok(get("cache").y >= get("db").y + get("db").height);
  const outline = (await run("read_document", { document_id: made.id })).outline;
  assert.deepEqual(outline.shapes.map((s) => s.label), ["Public API", "Database", "Cache"]);
  assert.equal(outline.other[0].id, "pen");

  for (const [args, error] of [
    [{ remove: ["nope"] }, /nothing with the id "nope"/],
    [{ add_shapes: [{ id: "api", label: "x" }] }, /more than once/],
    [{ add_arrows: [{ from: "api", to: "ghost" }] }, /ghost/],
    [{}, /Nothing to change/],
  ])
    assert.match((await run("edit_drawing", { document_id: made.id, ...args })).error, error);

  const list = await run("list_versions", { document_id: made.id });
  assert.deepEqual(list.map((v) => [v.author, v.message]), [["Robot", "Move the API, add a cache"], ["the owner", null], ["Robot", null]]);
  const old = await run("read_document", { document_id: made.id, version_id: list[2].id });
  assert.deepEqual(old.outline.shapes.map((s) => s.id), ["web", "api", "db"]);
  await run("restore_version", { document_id: made.id, version_id: list[1].id });
  scene = await read();
  assert.ok(get("web") && get("pen"));
  assert.equal((await run("list_versions", { document_id: made.id })).length, 4);
});

test("the first note is the main one, and links form a web", async () => {
  const p = await ok("POST", "/api/projects", { name: "Web" });
  const add = (title, content = "", kind = "note") => ok("POST", `/api/projects/${p.id}/documents`, { kind, title, ...(kind === "note" && { content }) });
  const main = () => ok("GET", `/api/projects/${p.id}`).then((x) => x.main_note_id);
  const set = (mainNoteId) => call("PATCH", `/api/projects/${p.id}`, { mainNoteId });
  const picture = await add("Picture", "", "drawing");
  assert.equal(await main(), null);
  const start = await add("Start", "[[Second]] [[second|again]] ![[Picture]] [[Nowhere]] [[Start]]");
  const second = await add("Second", "Back to [[start#Top]]");
  assert.equal(await main(), start.id);
  const links = (await ok("GET", `/api/projects/${p.id}/links`)).map(String).sort();
  assert.deepEqual(links, [[start.id, second.id], [start.id, picture.id], [second.id, start.id]].map(String).sort());

  assert.equal((await set(second.id)).status, 200);
  await ok("PATCH", `/api/projects/${p.id}`, { description: "x" });
  assert.equal(await main(), second.id);
  assert.equal((await set(picture.id)).status, 400);
  const other = await ok("POST", "/api/projects", { name: "Elsewhere" });
  const foreign = await ok("POST", `/api/projects/${other.id}/documents`, { kind: "note", title: "Foreign" });
  assert.equal((await set(foreign.id)).status, 400);
  const files = unzipSync(await ok("GET", `/api/projects/${p.id}/export`));
  assert.match(strFromU8(files["Web/README.md"]), /Start with \[\[Second\]\]/);
  await ok("DELETE", `/api/documents/${second.id}`);
  assert.equal(await main(), null);
});
