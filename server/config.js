import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;

function required(name) {
  if (!env[name]) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
  return env[name];
}

const origin = new URL(env.ORIGIN || "http://localhost:3210");

export const config = {
  root,
  dataDir: path.resolve(root, env.DATA_DIR || "data"),
  origin: origin.origin,
  allowedOrigins: [origin.origin],
  rpID: origin.hostname,
  secureCookies: origin.protocol === "https:",
  host: env.HOST || "127.0.0.1",
  port: Number(env.PORT || 3210),
  claudeImage: env.CLAUDE_IMAGE || "silly-ideas-claude",
  db: {
    host: env.DB_HOST || "127.0.0.1",
    port: Number(env.DB_PORT || 3307),
    database: required("DB_NAME"),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
  },
};
