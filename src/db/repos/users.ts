import { sql } from '../client.js';

export type Role = 'admin' | 'client';
export type User = { id: number; email: string; name: string; role: Role; clientId: number | null; disabled: boolean; lastLoginAt: Date | null };

type Row = { id: string; email: string; name: string; role: Role; client_id: string | null; disabled: boolean; last_login_at: Date | null };
const toUser = (r: Row): User => ({
  id: Number(r.id),
  email: r.email,
  name: r.name,
  role: r.role,
  clientId: r.client_id === null ? null : Number(r.client_id),
  disabled: r.disabled,
  lastLoginAt: r.last_login_at,
});

export async function findUserForLogin(email: string): Promise<(User & { passwordHash: string }) | null> {
  const [r] = await sql<(Row & { password_hash: string })[]>`SELECT * FROM users WHERE lower(email) = lower(${email})`;
  return r ? { ...toUser(r), passwordHash: r.password_hash } : null;
}

export async function getUser(id: number): Promise<User | null> {
  const [r] = await sql<Row[]>`SELECT * FROM users WHERE id = ${id}`;
  return r ? toUser(r) : null;
}

export async function getPasswordHash(id: number): Promise<string | null> {
  const [r] = await sql<{ password_hash: string }[]>`SELECT password_hash FROM users WHERE id = ${id}`;
  return r?.password_hash ?? null;
}

export async function listClientUsers(clientId: number): Promise<User[]> {
  return (await sql<Row[]>`SELECT * FROM users WHERE client_id = ${clientId} ORDER BY id`).map(toUser);
}

export async function createUser(u: { email: string; name: string; role: Role; clientId: number | null; passwordHash: string }): Promise<number> {
  const [r] = await sql<{ id: string }[]>`
    INSERT INTO users (email, name, role, client_id, password_hash)
    VALUES (${u.email.trim()}, ${u.name.trim()}, ${u.role}, ${u.clientId}, ${u.passwordHash}) RETURNING id`;
  return Number(r.id);
}

export async function emailTaken(email: string): Promise<boolean> {
  const [r] = await sql`SELECT 1 FROM users WHERE lower(email) = lower(${email.trim()})`;
  return Boolean(r);
}

export async function setPassword(id: number, passwordHash: string) {
  await sql.begin(async (tx) => {
    await tx`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${id}`;
    await tx`DELETE FROM sessions WHERE user_id = ${id}`; // derruba sessões antigas
  });
}

export async function setDisabled(id: number, disabled: boolean) {
  await sql.begin(async (tx) => {
    await tx`UPDATE users SET disabled = ${disabled} WHERE id = ${id}`;
    if (disabled) await tx`DELETE FROM sessions WHERE user_id = ${id}`;
  });
}

export async function touchLogin(id: number) {
  await sql`UPDATE users SET last_login_at = now() WHERE id = ${id}`;
}
