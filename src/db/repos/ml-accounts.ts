import { sql } from '../client.js';

export type MlAccountStatus = 'pending' | 'active' | 'expired';
export type MlAccount = {
  id: number;
  clientId: number;
  affiliateTag: string | null;
  status: MlAccountStatus;
  sessionSavedAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
};

type Row = { id: string; client_id: string; affiliate_tag: string | null; status: MlAccountStatus; session_saved_at: Date | null; last_ok_at: Date | null; last_error: string | null };
const toAccount = (r: Row): MlAccount => ({
  id: Number(r.id),
  clientId: Number(r.client_id),
  affiliateTag: r.affiliate_tag,
  status: r.status,
  sessionSavedAt: r.session_saved_at,
  lastOkAt: r.last_ok_at,
  lastError: r.last_error,
});

export async function getAccountByClient(clientId: number): Promise<MlAccount | null> {
  const [r] = await sql<Row[]>`SELECT * FROM ml_accounts WHERE client_id = ${clientId}`;
  return r ? toAccount(r) : null;
}

export async function getAccount(id: number): Promise<MlAccount | null> {
  const [r] = await sql<Row[]>`SELECT * FROM ml_accounts WHERE id = ${id}`;
  return r ? toAccount(r) : null;
}

/** Contas com sessão salva de clientes ativos (as expiradas também: o coletor re-testa). */
export async function listUsableAccounts(): Promise<MlAccount[]> {
  return (
    await sql<Row[]>`
      SELECT a.* FROM ml_accounts a JOIN clients c ON c.id = a.client_id
      WHERE c.active AND a.status <> 'pending'
      ORDER BY (a.status = 'active') DESC, a.last_ok_at DESC NULLS LAST`
  ).map(toAccount);
}

export async function markSessionSaved(id: number) {
  await sql`UPDATE ml_accounts SET status = 'active', session_saved_at = now(), last_ok_at = now(), last_error = NULL WHERE id = ${id}`;
}

export async function markAccountOk(id: number, detectedTag: string | null) {
  await sql`
    UPDATE ml_accounts SET status = 'active', last_ok_at = now(), last_error = NULL,
      affiliate_tag = COALESCE(affiliate_tag, ${detectedTag})
    WHERE id = ${id}`;
}

export async function markAccountExpired(id: number, error: string) {
  await sql`UPDATE ml_accounts SET status = 'expired', last_error = ${error.slice(0, 300)} WHERE id = ${id}`;
}

export async function setAffiliateTag(id: number, tag: string | null) {
  await sql`UPDATE ml_accounts SET affiliate_tag = ${tag} WHERE id = ${id}`;
}
