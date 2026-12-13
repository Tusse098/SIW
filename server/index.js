import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import { config } from "./config.js";
import { migrate, pool } from "./db.js";
import { HttpError } from "./errors.js";
import { authRoutes, prepareSetup, requireSameOrigin } from "./auth.js";
import { apiRoutes } from "./api.js";
import { listenForClaude, mcpRoutes } from "./mcp.js";
import { attachTerminal, socketPath, stopAllTerminals } from "./terminal.js";

await migrate();

const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' data: blob:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  });
  next();
});

app.use("/mcp", mcpRoutes());
app.use("/api", requireSameOrigin);
app.use("/api/auth", authRoutes({ onSignOut: stopAllTerminals }));
app.use("/api", apiRoutes());
app.use("/api", () => {
  throw new HttpError(404, "Not found");
});

// Excalidraw loads its fonts from here instead of a third-party CDN.
app.use(
  "/fonts",
  express.static(path.join(config.root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts"), { maxAge: "30d" }),
);
const dist = path.join(config.root, "dist");
app.use("/assets", express.static(path.join(dist, "assets"), { maxAge: "1y", immutable: true, fallthrough: false }));
app.use(express.static(dist, { index: false }));
app.get("/{*path}", (_req, res) => {
  const page = path.join(dist, "index.html");
  if (!fs.existsSync(page)) return res.status(503).send("Run `npm run build` first.");
  res.set("Cache-Control", "no-cache").sendFile(page);
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status ?? err.statusCode ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Something went wrong on the server" : err.message, ...err.extra });
});

const server = http.createServer(app);
attachTerminal(server);
const claudeSocket = listenForClaude(socketPath);
const setupCode = await prepareSetup();
server.listen(config.port, config.host, () => {
  console.log(`Silly Ideas is running. Open ${config.origin}`);
  if (setupCode) console.log(`\nNo passkey yet. Setup code: ${setupCode}\n`);
});

async function shutdown() {
  server.close();
  server.closeAllConnections();
  claudeSocket.close();
  await stopAllTerminals();
  await pool.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
