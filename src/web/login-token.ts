import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../shared/config.js';

/**
 * Link de login do ML: `<expiraEmMs>.<contaId>.<nonce>.<assinatura>` — HMAC, sem estado no servidor.
 * Uso único é garantido pelo servidor (nonces usados ficam em memória até expirar).
 */
export function createLoginToken(accountId: number, ttlMin = config.loginLinkTtlMin): string {
  const exp = Date.now() + ttlMin * 60_000;
  const nonce = randomBytes(12).toString('base64url');
  const payload = `${exp}.${accountId}.${nonce}`;
  return `${payload}.${sign(payload)}`;
}

export type LoginToken = { nonce: string; exp: number; accountId: number };

export function verifyLoginToken(token: string | null): LoginToken | null {
  if (!token || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [expStr, accStr, nonce, sig] = parts;
  const expected = Buffer.from(sign(`${expStr}.${accStr}.${nonce}`));
  const got = Buffer.from(sig);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  const exp = Number(expStr);
  const accountId = Number(accStr);
  if (!Number.isFinite(exp) || Date.now() > exp || !Number.isInteger(accountId)) return null;
  return { nonce, exp, accountId };
}

function sign(payload: string): string {
  return createHmac('sha256', config.loginLinkSecret()).update(`ml-login:v2:${payload}`).digest('base64url');
}

export const loginLinkFor = (accountId: number) => `${config.publicUrl}/conectar-ml?t=${encodeURIComponent(createLoginToken(accountId))}`;
