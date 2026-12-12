// Optional accounts. Nothing is behind a login wall: the demo and any shared office link work without one.
// An account remembers who you are and which offices you belong to. Passwords are hashed with scrypt; sessions are
// random tokens stored hashed in Netlify Database and sent as an HttpOnly cookie.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { sql } from "./db.mts";
import { UserError } from "./http.mts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const COOKIE = "bm_session";
const SESSION_DAYS = 30;

let ready: Promise<void> | null = null;
export function ensureAuthSchema(): Promise<void> {
  if (!ready) {
    const s = sql();
    ready = (async () => {
      await s`CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        pass_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL
      )`;
      await s`CREATE TABLE IF NOT EXISTS memberships (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, user_id)
      )`;
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

export type User = { id: string; email: string; name: string };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `s1$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function checkPassword(pw: string, stored: string) {
  const [v, saltHex, keyHex] = stored.split("$");
  if (v !== "s1" || !saltHex || !keyHex) return false;
  const key = await scrypt(pw, Buffer.from(saltHex, "hex"), 64);
  const want = Buffer.from(keyHex, "hex");
  return want.length === key.length && timingSafeEqual(want, key);
}

// Slow down password guessing: 8 failures per email per 15 minutes.
const failures = new Map<string, { n: number; until: number }>();
function guard(email: string) {
  const f = failures.get(email);
  if (f && f.n >= 8 && Date.now() < f.until) throw new UserError("Too many attempts. Wait a few minutes and try again.", 429);
}
function recordFailure(email: string) {
  const f = failures.get(email);
  const fresh = !f || Date.now() > f.until;
  failures.set(email, { n: fresh ? 1 : f!.n + 1, until: Date.now() + 15 * 60_000 });
}

const normEmail = (e: unknown) => String(e ?? "").trim().toLowerCase().slice(0, 200);

export async function signup(nameIn: unknown, emailIn: unknown, password: unknown): Promise<User> {
  const name = String(nameIn ?? "").trim().slice(0, 40);
  const email = normEmail(emailIn);
  const pw = String(password ?? "");
  if (!name) throw new UserError("Tell us your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Enter a valid email address.");
  if (pw.length < 8) throw new UserError("Use a password of at least 8 characters.");
  if (pw.length > 200) throw new UserError("That password is too long.");
  const id = "u_" + randomBytes(9).toString("base64url");
  const rows = await sql()<User>`
    INSERT INTO users (id, email, name, pass_hash) VALUES (${id}, ${email}, ${name}, ${await hashPassword(pw)})
    ON CONFLICT (email) DO NOTHING
    RETURNING id, email, name`;
  if (!rows[0]) throw new UserError("There's already an account with that email. Sign in instead.", 409);
  return rows[0];
}

export async function login(emailIn: unknown, password: unknown): Promise<User> {
  const email = normEmail(emailIn);
  guard(email);
  const rows = await sql()<User & { pass_hash: string }>`SELECT id, email, name, pass_hash FROM users WHERE email = ${email}`;
  const ok = rows[0] && (await checkPassword(String(password ?? ""), rows[0].pass_hash));
  if (!ok) {
    recordFailure(email);
    throw new UserError("That email and password don't match.", 401);
  }
  failures.delete(email);
  return { id: rows[0].id, email: rows[0].email, name: rows[0].name };
}

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await sql()`INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${sha(token)}, ${userId}, now() + ${SESSION_DAYS + " days"}::interval)`;
  return token;
}

function tokenFrom(req: Request) {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,})`));
  return m?.[1] ?? null;
}

export async function userFromRequest(req: Request): Promise<User | null> {
  const token = tokenFrom(req);
  if (!token) return null;
  const rows = await sql()<User>`
    SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha(token)} AND s.expires_at > now()`;
  return rows[0] ?? null;
}

export async function endSession(req: Request) {
  const token = tokenFrom(req);
  if (token) await sql()`DELETE FROM sessions WHERE token_hash = ${sha(token)}`;
}

export function sessionCookie(req: Request, token: string | null) {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return token
    ? `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`
    : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export async function joinWorkspace(workspaceId: string, userId: string, role = "member") {
  await sql()`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${workspaceId}, ${userId}, ${role})
    ON CONFLICT (workspace_id, user_id) DO NOTHING`;
}

export async function myWorkspaces(userId: string) {
  return sql()<{ id: string; name: string; role: string; is_demo: boolean; joined_at: string }>`
    SELECT w.id, w.name, m.role, w.is_demo, m.joined_at FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = ${userId} ORDER BY m.joined_at DESC LIMIT 30`;
}
