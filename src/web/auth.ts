/**
 * Autenticação do painel: usuários com senha (scrypt), sessões no Postgres (só o hash do token),
 * cookie HttpOnly/SameSite, limite de tentativas de login e controle de acesso por cliente.
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from '../db/client.js';
import { getUser, type User } from '../db/repos/users.js';
import { config } from '../shared/config.js';
import { HttpError, type Ctx } from './http.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const SESSION_DAYS = 30;

export const SESSION_COOKIE = config.secureCookies ? '__Host-sid' : 'sid';

// ---- senhas ---------------------------------------------------------------

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scrypt(pw, Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(key, expected);
}

/** Senha aleatória legível (para novos usuários/reset). */
export function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(14);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export const PASSWORD_MIN = 10;

// ---- sessões --------------------------------------------------------------

const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

export async function createSession(userId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (id, user_id, expires_at) VALUES (${tokenHash(token)}, ${userId}, now() + ${`${SESSION_DAYS} days`}::interval)`;
  return token;
}

export function sessionCookie(token: string | null) {
  const secure = config.secureCookies ? '; Secure' : '';
  if (!token) return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; SameSite=Lax${secure}`;
}

/** Usuário da sessão (renova a validade no máximo a cada 10 min para não escrever a cada request). */
export async function userFromSession(token: string | undefined): Promise<User | null> {
  if (!token || token.length > 100) return null;
  const id = tokenHash(token);
  const [s] = await sql<{ user_id: string; last_seen_at: Date }[]>`
    SELECT user_id, last_seen_at FROM sessions WHERE id = ${id} AND expires_at > now()`;
  if (!s) return null;
  const user = await getUser(Number(s.user_id));
  if (!user || user.disabled) return null;
  if (Date.now() - s.last_seen_at.getTime() > 10 * 60_000) {
    await sql`UPDATE sessions SET last_seen_at = now(), expires_at = now() + ${`${SESSION_DAYS} days`}::interval WHERE id = ${id}`;
  }
  return user;
}

export async function destroySession(token: string | undefined) {
  if (token) await sql`DELETE FROM sessions WHERE id = ${tokenHash(token)}`;
}

export async function purgeExpiredSessions() {
  await sql`DELETE FROM sessions WHERE expires_at < now()`;
}

// ---- limite de tentativas ---------------------------------------------------

const attempts = new Map<string, { n: number; first: number }>();
const WINDOW_MS = 15 * 60_000;

/** true se ainda pode tentar. Conta por IP e por e-mail (10 falhas em 15 min). */
export function loginAllowed(ip: string, email: string): boolean {
  const now = Date.now();
  for (const key of [`ip:${ip}`, `em:${email.toLowerCase()}`]) {
    const a = attempts.get(key);
    if (a && now - a.first < WINDOW_MS && a.n >= (key.startsWith('ip:') ? 30 : 10)) return false;
  }
  return true;
}

export function recordLoginFailure(ip: string, email: string) {
  const now = Date.now();
  for (const key of [`ip:${ip}`, `em:${email.toLowerCase()}`]) {
    const a = attempts.get(key);
    if (!a || now - a.first >= WINDOW_MS) attempts.set(key, { n: 1, first: now });
    else a.n++;
  }
}

export function clearLoginFailures(email: string) {
  attempts.delete(`em:${email.toLowerCase()}`);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, a] of attempts) if (now - a.first >= WINDOW_MS) attempts.delete(k);
}, 60_000).unref();

// ---- autorização ------------------------------------------------------------

export function requireUser(ctx: Ctx): User {
  if (!ctx.user) throw new HttpError(401, 'login');
  return ctx.user;
}

export function requireAdmin(ctx: Ctx): User {
  const u = requireUser(ctx);
  if (u.role !== 'admin') throw new HttpError(403, 'Acesso restrito ao administrador.');
  return u;
}

/** Admin acessa qualquer cliente; usuário de cliente só o próprio. */
export function requireClientAccess(ctx: Ctx, clientId: number): User {
  const u = requireUser(ctx);
  if (u.role === 'admin' || u.clientId === clientId) return u;
  throw new HttpError(404, 'Não encontrado');
}

export const homeFor = (u: User) => (u.role === 'admin' ? '/admin' : `/c/${u.clientId}`);
