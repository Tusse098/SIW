import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express from "express";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { config } from "./config.js";
import { query, transaction } from "./db.js";
import { HttpError, badRequest } from "./errors.js";

const SESSION_DAYS = 30;
const FLOW_MS = 5 * 60_000;
const SESSION = config.secureCookies ? "__Host-session" : "ideas_session";
const FLOW = config.secureCookies ? "__Host-flow" : "ideas_flow";
const cookieOptions = { httpOnly: true, sameSite: "strict", secure: config.secureCookies, path: "/" };

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
}

export async function isSignedIn(req) {
  const token = readCookie(req, SESSION);
  if (!token) return false;
  const rows = await query("SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP()", [
    sha256(token),
  ]);
  return rows.length > 0;
}

export async function requireSession(req, _res, next) {
  if (!(await isSignedIn(req))) throw new HttpError(401, "Sign in first");
  next();
}

export const isAllowedOrigin = (origin) => config.allowedOrigins.includes(origin);

/** Blocks other websites from using the session cookie to change anything. */
export function requireSameOrigin(req, _res, next) {
  if (!["GET", "HEAD"].includes(req.method) && !isAllowedOrigin(req.headers.origin))
    throw new HttpError(403, "Request came from another site");
  next();
}

// ---------- first-time setup ----------

// Without this code, whoever found the site first could claim it.
let setupCode = null;

const passkeyCount = async (conn) =>
  (await query("SELECT COUNT(*) AS n FROM passkeys", [], conn))[0].n;

export async function prepareSetup() {
  if (await passkeyCount()) return null;
  setupCode = randomBytes(16).toString("hex");
  return setupCode;
}

function checkSetupCode(value) {
  if (!setupCode || typeof value !== "string") return false;
  return timingSafeEqual(Buffer.from(sha256(value.trim())), Buffer.from(sha256(setupCode)));
}

// ---------- WebAuthn challenges: short-lived and single use ----------

const flows = new Map();

function startFlow(res, type, challenge) {
  const now = Date.now();
  for (const [id, flow] of flows) if (flow.expires < now || flows.size > 500) flows.delete(id);
  const id = randomBytes(24).toString("base64url");
  flows.set(id, { type, challenge, expires: now + FLOW_MS });
  res.cookie(FLOW, id, { ...cookieOptions, maxAge: FLOW_MS });
}

function finishFlow(req, res, type) {
  const id = readCookie(req, FLOW);
  const flow = flows.get(id);
  flows.delete(id);
  res.clearCookie(FLOW, cookieOptions);
  if (!flow || flow.type !== type || flow.expires < Date.now())
    throw badRequest("That took too long. Please try again.");
  return flow.challenge;
}

async function startSession(res) {
  const token = randomBytes(32).toString("base64url");
  await query("DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()");
  await query(
    `INSERT INTO sessions (token_hash, expires_at) VALUES (?, UTC_TIMESTAMP() + INTERVAL ${SESSION_DAYS} DAY)`,
    [sha256(token)],
  );
  res.cookie(SESSION, token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400_000 });
}

export function authRoutes({ onSignOut }) {
  const router = express.Router();
  router.use(express.json({ limit: "100kb" }));

  router.get("/status", async (req, res) => {
    res.json({ signedIn: await isSignedIn(req), needsSetup: (await passkeyCount()) === 0 });
  });

  // Allowed with the setup code while no passkey exists, or when signed in.
  router.post("/register/options", async (req, res) => {
    if (!(await isSignedIn(req))) {
      if (await passkeyCount()) throw new HttpError(403, "This site already has an owner");
      if (!checkSetupCode(req.body?.setupCode)) throw new HttpError(403, "That setup code isn't right");
    }
    const existing = await query("SELECT id, transports FROM passkeys");
    const options = await generateRegistrationOptions({
      rpName: "Silly Ideas",
      rpID: config.rpID,
      userID: new TextEncoder().encode("silly-ideas-owner"),
      userName: "owner",
      userDisplayName: "Owner",
      attestationType: "none",
      excludeCredentials: existing.map((k) => ({ id: k.id, transports: JSON.parse(k.transports) })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    startFlow(res, "register", options.challenge);
    res.json(options);
  });

  router.post("/register/verify", async (req, res) => {
    const signedIn = await isSignedIn(req);
    const expectedChallenge = finishFlow(req, res, "register");
    const result = await verifyRegistrationResponse({
      response: req.body?.response,
      expectedChallenge,
      expectedOrigin: config.allowedOrigins,
      expectedRPID: config.rpID,
      requireUserVerification: true,
    }).catch((err) => {
      throw badRequest(`The passkey couldn't be verified: ${err.message}`);
    });
    if (!result.verified) throw badRequest("The passkey couldn't be verified");
    const { credential } = result.registrationInfo;
    const name = String(req.body?.name ?? "").trim().slice(0, 100) || "Passkey";
    await transaction(async (conn) => {
      // Lock so two simultaneous first registrations can't both succeed.
      const keys = await query("SELECT id FROM passkeys FOR UPDATE", [], conn);
      if (keys.length && !signedIn) throw new HttpError(403, "This site already has an owner");
      await query(
        "INSERT INTO passkeys (id, public_key, counter, transports, name) VALUES (?, ?, ?, ?, ?)",
        [
          credential.id,
          Buffer.from(credential.publicKey),
          credential.counter,
          JSON.stringify(credential.transports ?? []),
          name,
        ],
        conn,
      );
    });
    setupCode = null;
    if (!signedIn) await startSession(res);
    res.json({ ok: true });
  });

  router.post("/login/options", async (_req, res) => {
    const options = await generateAuthenticationOptions({ rpID: config.rpID, userVerification: "required" });
    startFlow(res, "login", options.challenge);
    res.json(options);
  });

  router.post("/login/verify", async (req, res) => {
    const expectedChallenge = finishFlow(req, res, "login");
    const response = req.body?.response;
    const [key] = await query("SELECT * FROM passkeys WHERE id = ?", [String(response?.id ?? "")]);
    if (!key) throw new HttpError(401, "That passkey isn't registered here");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: config.allowedOrigins,
      expectedRPID: config.rpID,
      requireUserVerification: true,
      credential: {
        id: key.id,
        publicKey: new Uint8Array(key.public_key),
        counter: Number(key.counter),
        transports: JSON.parse(key.transports),
      },
    }).catch(() => ({ verified: false }));
    if (!result.verified) throw new HttpError(401, "The passkey couldn't be verified");
    await query("UPDATE passkeys SET counter = ?, last_used_at = UTC_TIMESTAMP() WHERE id = ?", [
      result.authenticationInfo.newCounter,
      key.id,
    ]);
    await startSession(res);
    res.json({ ok: true });
  });

  router.post("/logout", requireSession, async (req, res) => {
    await query("DELETE FROM sessions WHERE token_hash = ?", [sha256(readCookie(req, SESSION))]);
    res.clearCookie(SESSION, cookieOptions);
    onSignOut();
    res.json({ ok: true });
  });

  router.get("/passkeys", requireSession, async (_req, res) => {
    res.json(await query("SELECT id, name, created_at, last_used_at FROM passkeys ORDER BY created_at"));
  });

  router.delete("/passkeys/:id", requireSession, async (req, res) => {
    await transaction(async (conn) => {
      const keys = await query("SELECT id FROM passkeys FOR UPDATE", [], conn);
      if (keys.length < 2) throw badRequest("Add another passkey before removing your last one");
      await query("DELETE FROM passkeys WHERE id = ?", [req.params.id], conn);
    });
    res.json({ ok: true });
  });

  return router;
}
