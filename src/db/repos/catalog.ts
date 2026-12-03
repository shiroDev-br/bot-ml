/** Catálogo compartilhado: produtos vistos pelo coletor, histórico de preço e tags de origem. */
import type { HubProduct } from '../../mercadolivre/hub-search.js';
import { TZ } from '../../shared/time.js';
import { sql } from '../client.js';

/** Upsert do produto + histórico (só grava quando o preço muda) + tag da consulta que o encontrou. */
export async function upsertProduct(p: HubProduct, tag: string) {
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO products (product_key, item_id, url, title, image_url, price, previous_price, discount_pct,
                            commission_pct, extra_commission, best_seller, sold_label, rating)
      VALUES (${p.productKey}, ${p.itemId}, ${p.url}, ${p.title}, ${p.imageUrl}, ${p.price}, ${p.previousPrice},
              ${p.discountPct}, ${p.commissionPct}, ${p.extraCommission}, ${p.bestSeller}, ${p.soldLabel}, ${p.rating})
      ON CONFLICT (product_key) DO UPDATE SET
        item_id = EXCLUDED.item_id, url = EXCLUDED.url, title = EXCLUDED.title, image_url = EXCLUDED.image_url,
        price = EXCLUDED.price, previous_price = EXCLUDED.previous_price, discount_pct = EXCLUDED.discount_pct,
        commission_pct = EXCLUDED.commission_pct, extra_commission = EXCLUDED.extra_commission,
        best_seller = EXCLUDED.best_seller, sold_label = EXCLUDED.sold_label, rating = EXCLUDED.rating,
        last_seen_at = now()`;
    await tx`
      INSERT INTO price_history (product_key, price, previous_price)
      SELECT ${p.productKey}, ${p.price}, ${p.previousPrice}
      WHERE NOT EXISTS (
        SELECT 1 FROM (SELECT price FROM price_history WHERE product_key = ${p.productKey} ORDER BY seen_at DESC LIMIT 1) last
        WHERE last.price = ${p.price})`;
    await tx`
      INSERT INTO product_tags (product_key, tag) VALUES (${p.productKey}, ${tag})
      ON CONFLICT (product_key, tag) DO UPDATE SET last_seen_at = now()`;
  });
}

export type PoolProduct = {
  productKey: string;
  itemId: string;
  url: string;
  title: string;
  imageUrl: string | null;
  price: number;
  previousPrice: number | null;
  discountPct: number;
  commissionPct: number | null;
  extraCommission: boolean;
  bestSeller: boolean;
  soldLabel: string | null;
  rating: number | null;
  /** tag mais recente que trouxe o produto para este cliente (origem exibida no painel) */
  source: string;
  minPrice30d: number | null;
  changes30d: number;
  /** tem tag de alguma categoria em destaque do cliente */
  boosted: boolean;
};

type PoolQuery = {
  clientId: number;
  /** null = qualquer produto */
  tags: string[] | null;
  freshMin: number;
  minDiscountPct: number;
  minPrice: number;
  maxPrice: number | null;
  cooldownDays: number;
  limit?: number;
  boostTags?: string[] | null;
  /** bloqueia o que já saiu/está na fila HOJE (mesmo produto, anúncio ou título), sem exceção de preço */
  noSameDay?: boolean;
};

/**
 * Produtos vistos recentemente que passam no filtro "barato" (SQL) do cliente e não estão em
 * cooldown para ele. O resto do filtro (palavras, comissão, score) é aplicado em TypeScript.
 */
export async function selectPool(q: PoolQuery): Promise<PoolProduct[]> {
  const fresh = `${q.freshMin} minutes`;
  const cooldown = `${q.cooldownDays} days`;
  const tagFilter = q.tags
    ? sql`AND EXISTS (SELECT 1 FROM product_tags t WHERE t.product_key = p.product_key AND t.tag IN ${sql(q.tags)} AND t.last_seen_at > now() - ${fresh}::interval)`
    : sql``;
  const rows = await sql<
    {
      product_key: string; item_id: string; url: string; title: string; image_url: string | null; price: string; previous_price: string | null;
      discount_pct: number; commission_pct: string | null; extra_commission: boolean; best_seller: boolean; sold_label: string | null;
      rating: string | null; source: string | null; min_price: string | null; changes: string; boosted: boolean;
    }[]
  >`
    SELECT p.*,
      (SELECT t.tag FROM product_tags t WHERE t.product_key = p.product_key
         ${q.tags ? sql`AND t.tag IN ${sql(q.tags)}` : sql``}
         ORDER BY t.last_seen_at DESC LIMIT 1) AS source,
      h.min_price, h.changes,
      ${q.boostTags?.length ? sql`EXISTS (SELECT 1 FROM product_tags b WHERE b.product_key = p.product_key AND b.tag IN ${sql(q.boostTags)})` : sql`false`} AS boosted
    FROM products p
    CROSS JOIN LATERAL (
      SELECT min(price) AS min_price, count(*) AS changes FROM price_history
      WHERE product_key = p.product_key AND seen_at > now() - interval '30 days') h
    WHERE p.last_seen_at > now() - ${fresh}::interval
      AND p.discount_pct >= ${q.minDiscountPct}
      AND p.price >= ${q.minPrice}
      ${q.maxPrice !== null ? sql`AND p.price <= ${q.maxPrice}` : sql``}
      ${tagFilter}
      AND NOT EXISTS (
        SELECT 1 FROM offers o
        WHERE o.client_id = ${q.clientId} AND o.product_key = p.product_key
          AND (o.status = 'queued'
               OR (o.status IN ('sent', 'skipped') AND o.created_at > now() - ${cooldown}::interval AND p.price > o.price * 0.95)))
      ${q.noSameDay ? sql`AND NOT EXISTS (
        SELECT 1 FROM offers o2 JOIN products p2 ON p2.product_key = o2.product_key
        WHERE o2.client_id = ${q.clientId} AND o2.status IN ('queued', 'sent', 'skipped')
          AND COALESCE(o2.sent_at, o2.created_at) >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}
          AND (o2.product_key = p.product_key OR p2.item_id = p.item_id OR lower(p2.title) = lower(p.title)))` : sql``}
    ORDER BY ${q.boostTags?.length ? sql`boosted DESC,` : sql``} p.discount_pct DESC
    LIMIT ${q.limit ?? 400}`;
  return rows.map((r) => ({
    productKey: r.product_key,
    itemId: r.item_id,
    url: r.url,
    title: r.title,
    imageUrl: r.image_url,
    price: Number(r.price),
    previousPrice: r.previous_price === null ? null : Number(r.previous_price),
    discountPct: r.discount_pct,
    commissionPct: r.commission_pct === null ? null : Number(r.commission_pct),
    extraCommission: r.extra_commission,
    bestSeller: r.best_seller,
    soldLabel: r.sold_label,
    rating: r.rating === null ? null : Number(r.rating),
    source: r.source ?? 'catalog',
    minPrice30d: r.min_price === null ? null : Number(r.min_price),
    changes30d: Number(r.changes),
    boosted: r.boosted,
  }));
}

export async function catalogStats() {
  const [r] = await sql<{ products: string; fresh: string; history: string }[]>`
    SELECT (SELECT count(*) FROM products) AS products,
           (SELECT count(*) FROM products WHERE last_seen_at > now() - interval '90 minutes') AS fresh,
           (SELECT count(*) FROM price_history) AS history`;
  return { products: Number(r.products), fresh: Number(r.fresh), history: Number(r.history) };
}
