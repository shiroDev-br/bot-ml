/** Cupons com código (Promobit) e o que já foi postado/preparado para cada cliente. */
import type { CouponCode } from '../../coupons/promobit.js';
import { TZ } from '../../shared/time.js';
import { sql } from '../client.js';

export async function upsertCouponCodes(list: CouponCode[]) {
  for (const c of list) {
    await sql`
      INSERT INTO coupon_codes (code, title, discount, discount_on, instructions, valid_until, published_at, source_url)
      VALUES (${c.code}, ${c.title}, ${c.discount}, ${c.discountOn}, ${c.instructions}, ${c.validUntil}, ${c.publishedAt}, ${c.sourceUrl})
      ON CONFLICT (code) DO UPDATE SET title = EXCLUDED.title, discount = EXCLUDED.discount, discount_on = EXCLUDED.discount_on,
        instructions = EXCLUDED.instructions, valid_until = EXCLUDED.valid_until, published_at = EXCLUDED.published_at,
        source_url = EXCLUDED.source_url, last_seen_at = now()`;
  }
}

export type StoredCouponCode = CouponCode & { mlUrl: string | null; campaignId: string | null; mlStatus: string | null };

type Row = {
  code: string; title: string; discount: string | null; discount_on: string | null; instructions: string | null; valid_until: Date | null;
  published_at: Date | null; source_url: string | null; ml_url: string | null; campaign_id: string | null; ml_status: string | null;
};
const toCode = (r: Row): StoredCouponCode => ({
  code: r.code,
  title: r.title,
  discount: r.discount,
  discountOn: r.discount_on,
  instructions: r.instructions,
  validUntil: r.valid_until,
  publishedAt: r.published_at,
  sourceUrl: r.source_url,
  mlUrl: r.ml_url,
  campaignId: r.campaign_id,
  mlStatus: r.ml_status,
});

/** Ainda no Promobit (visto nas últimas 3 h) e válido por mais 30 min. */
const listed = sql`c.last_seen_at > now() - interval '3 hours' AND (c.valid_until IS NULL OR c.valid_until > now() + interval '30 minutes')`;
/** …e o ML aceitou o código na última 1 h 30 (muitos esgotam em minutos). */
const usable = sql`${listed} AND c.ml_status = 'valid' AND c.ml_checked_at > now() - interval '90 minutes'`;

/** Códigos listados que precisam de (re)validação no ML (nunca checados ou checados há > 45 min). */
export async function codesToCheck(limit = 15): Promise<string[]> {
  const rows = await sql<{ code: string }[]>`
    SELECT c.code FROM coupon_codes c WHERE ${listed}
      AND (c.ml_checked_at IS NULL OR c.ml_status = 'error' OR c.ml_checked_at < now() - interval '45 minutes')
      AND NOT (COALESCE(c.ml_status, '') IN ('invalid', 'unavailable') AND c.ml_checked_at > now() - interval '6 hours') -- COALESCE: nunca testado (NULL) entra
    ORDER BY (c.ml_checked_at IS NULL) DESC, (c.ml_status = 'valid') DESC, c.published_at DESC NULLS LAST LIMIT ${limit}`;
  return rows.map((r) => r.code);
}

export async function saveCodeCheck(code: string, status: string, message: string, campaignId: string | null) {
  await sql`
    UPDATE coupon_codes SET ml_status = ${status}, ml_message = ${message}, ml_checked_at = now(),
      campaign_id = COALESCE(${campaignId}, campaign_id)
    WHERE code = ${code}`;
}
/** Não manda o mesmo código para o cliente de novo em 12 h. */
const notRecent = (clientId: number) => sql`
  NOT EXISTS (SELECT 1 FROM coupon_posts p WHERE p.client_id = ${clientId} AND p.campaign_id = c.code AND p.ok AND p.sent_at > now() - interval '12 hours')`;

export const MAX_CODES_PER_MESSAGE = 10;

export type CouponProductLink = { title: string; price: number | null; shortUrl: string };

const CLAIM_HOURS = 24;
/** Reserva ativa de OUTRO cliente para o código. */
const claimedByOther = (clientId: number) => sql`
  EXISTS (SELECT 1 FROM coupon_claims k WHERE k.code = c.code AND k.client_id <> ${clientId}
            AND k.claimed_at > now() - ${`${CLAIM_HOURS} hours`}::interval)`;
const claimedByMe = (clientId: number) => sql`
  EXISTS (SELECT 1 FROM coupon_claims k WHERE k.code = c.code AND k.client_id = ${clientId}
            AND k.claimed_at > now() - ${`${CLAIM_HOURS} hours`}::interval)`;

/** Quantos clientes disputam os cupons agora (ativos, com cupons ligados e sem pausa). */
async function couponClients(): Promise<number> {
  const [r] = await sql<{ n: string }[]>`SELECT count(*) AS n FROM clients WHERE active AND coupons_enabled AND NOT sending_paused`;
  return Math.max(1, Number(r.n));
}

/**
 * Reserva os códigos do cliente (chamado pelo coletor, um cliente por vez — sem corrida).
 * Parte justa: total de códigos válidos ÷ clientes com cupons (máx. 10). Prefere os códigos do
 * tema do cliente (`prefer` diz se o código combina). Devolve os códigos reservados e ainda não enviados.
 */
export async function claimCodesForClient(clientId: number, prefer: (c: StoredCouponCode) => boolean): Promise<StoredCouponCode[]> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(7314007)`;
    const mine = (await tx<Row[]>`
      SELECT c.* FROM coupon_codes c WHERE ${usable} AND ${claimedByMe(clientId)} AND ${notRecent(clientId)}
      ORDER BY c.published_at DESC NULLS LAST`).map(toCode);
    const [{ total }] = await tx<{ total: string }[]>`SELECT count(*) AS total FROM coupon_codes c WHERE ${usable}`;
    const share = Math.min(MAX_CODES_PER_MESSAGE, Math.max(1, Math.ceil(Number(total) / (await couponClients()))));
    const need = share - mine.length;
    if (need <= 0) return mine.slice(0, MAX_CODES_PER_MESSAGE);

    const free = (await tx<Row[]>`
      SELECT c.* FROM coupon_codes c
      WHERE ${usable} AND ${notRecent(clientId)} AND NOT ${claimedByOther(clientId)} AND NOT ${claimedByMe(clientId)}
      ORDER BY c.published_at DESC NULLS LAST`).map(toCode);
    const picked = [...free.filter(prefer), ...free.filter((c) => !prefer(c))].slice(0, need);
    for (const c of picked) {
      await tx`
        INSERT INTO coupon_claims (code, client_id, claimed_at) VALUES (${c.code}, ${clientId}, now())
        ON CONFLICT (code) DO UPDATE SET client_id = EXCLUDED.client_id, claimed_at = now()`;
    }
    return [...mine, ...picked];
  });
}

/** Códigos reservados para o cliente e ainda não enviados a ele (até 10) — o que o sender posta. */
export async function codesForClient(clientId: number, limit = MAX_CODES_PER_MESSAGE): Promise<StoredCouponCode[]> {
  const rows = await sql<Row[]>`
    SELECT c.* FROM coupon_codes c WHERE ${usable} AND ${claimedByMe(clientId)} AND ${notRecent(clientId)}
    ORDER BY c.published_at DESC NULLS LAST LIMIT ${limit}`;
  return rows.map(toCode);
}

/** Dos códigos dados, os que ainda não têm itens preparados (24 h) para o cliente. */
export async function withoutProducts(clientId: number, codes: string[]): Promise<Set<string>> {
  if (!codes.length) return new Set();
  const rows = await sql<{ campaign_id: string }[]>`
    SELECT campaign_id FROM coupon_products WHERE client_id = ${clientId} AND campaign_id IN ${sql(codes)}
      AND prepared_at > now() - interval '24 hours'`;
  const done = new Set(rows.map((r) => r.campaign_id));
  return new Set(codes.filter((c) => !done.has(c)));
}

export async function saveCouponProducts(clientId: number, code: string, products: CouponProductLink[]) {
  await sql`
    INSERT INTO coupon_products (client_id, campaign_id, products, prepared_at) VALUES (${clientId}, ${code}, ${sql.json(products)}, now())
    ON CONFLICT (client_id, campaign_id) DO UPDATE SET products = EXCLUDED.products, prepared_at = now()`;
}

export async function getCouponProducts(clientId: number, codes: string[]): Promise<Map<string, CouponProductLink[]>> {
  if (!codes.length) return new Map();
  const rows = await sql<{ campaign_id: string; products: CouponProductLink[] }[]>`
    SELECT campaign_id, products FROM coupon_products
    WHERE client_id = ${clientId} AND campaign_id IN ${sql(codes)} AND prepared_at > now() - interval '24 hours'`;
  return new Map(rows.map((r) => [r.campaign_id, r.products]));
}

export async function lastCouponAt(numberId: number): Promise<Date | null> {
  const [r] = await sql<{ at: Date | null }[]>`SELECT max(sent_at) AS at FROM coupon_posts WHERE number_id = ${numberId}`;
  return r?.at ?? null;
}

export async function recordCouponPost(p: { clientId: number; numberId: number; code: string; groupJid: string; ok: boolean; error?: string }) {
  await sql`
    INSERT INTO coupon_posts (client_id, number_id, campaign_id, group_jid, ok, error)
    VALUES (${p.clientId}, ${p.numberId}, ${p.code}, ${p.groupJid}, ${p.ok}, ${p.error?.slice(0, 300) ?? null})`;
}

/** Para o painel. */
export async function couponStats(clientId: number) {
  const [r] = await sql<{ available: string; fresh: string; today: string; last_at: Date | null }[]>`
    SELECT (SELECT count(*) FROM coupon_codes c WHERE ${usable}) AS available,
           (SELECT count(*) FROM coupon_codes c WHERE ${usable} AND ${claimedByMe(clientId)} AND ${notRecent(clientId)}) AS fresh,
           (SELECT count(DISTINCT campaign_id) FROM coupon_posts WHERE client_id = ${clientId} AND ok
              AND sent_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}) AS today,
           (SELECT max(sent_at) FROM coupon_posts WHERE client_id = ${clientId} AND ok) AS last_at`;
  return { available: Number(r.available), fresh: Number(r.fresh), today: Number(r.today), lastAt: r.last_at };
}
