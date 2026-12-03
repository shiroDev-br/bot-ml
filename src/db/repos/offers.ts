import { TZ } from '../../shared/time.js';
import { sql } from '../client.js';

export type OfferStatus = 'queued' | 'sent' | 'expired' | 'failed' | 'skipped';

export async function insertOffer(o: {
  clientId: number;
  productKey: string;
  price: number;
  previousPrice: number | null;
  discountPct: number;
  commissionPct: number | null;
  score: number;
  affiliateUrl: string;
  source: string;
  cycleId: number | null;
}): Promise<number> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO offers (client_id, product_key, price, previous_price, discount_pct, commission_pct, score, affiliate_url, source, cycle_id)
    VALUES (${o.clientId}, ${o.productKey}, ${o.price}, ${o.previousPrice}, ${o.discountPct}, ${o.commissionPct}, ${o.score},
            ${o.affiliateUrl}, ${o.source}, ${o.cycleId})
    RETURNING id`;
  return Number(row.id);
}

/** Tudo que o sender precisa para montar e enviar a mensagem. */
export type OfferToSend = {
  id: number;
  clientId: number;
  status: OfferStatus;
  createdAt: Date;
  title: string;
  imageUrl: string | null;
  price: number;
  previousPrice: number | null;
  discountPct: number;
  bestSeller: boolean;
  rating: number | null;
  soldLabel: string | null;
  affiliateUrl: string;
};

export async function getOfferToSend(id: number): Promise<OfferToSend | null> {
  const [r] = await sql<
    { id: string; client_id: string; status: OfferStatus; created_at: Date; title: string; image_url: string | null; price: string; previous_price: string | null;
      discount_pct: number; best_seller: boolean; rating: string | null; sold_label: string | null; affiliate_url: string }[]
  >`
    SELECT o.id, o.client_id, o.status, o.created_at, p.title, p.image_url, o.price, o.previous_price, o.discount_pct,
           p.best_seller, p.rating, p.sold_label, o.affiliate_url
    FROM offers o JOIN products p USING (product_key) WHERE o.id = ${id}`;
  if (!r) return null;
  return {
    id: Number(r.id),
    clientId: Number(r.client_id),
    status: r.status,
    createdAt: r.created_at,
    title: r.title,
    imageUrl: r.image_url,
    price: Number(r.price),
    previousPrice: r.previous_price === null ? null : Number(r.previous_price),
    discountPct: r.discount_pct,
    bestSeller: r.best_seller,
    rating: r.rating === null ? null : Number(r.rating),
    soldLabel: r.sold_label,
    affiliateUrl: r.affiliate_url,
  };
}

export async function setOfferStatus(id: number, status: OfferStatus, onlyIf?: OfferStatus) {
  await sql`
    UPDATE offers SET status = ${status}, sent_at = CASE WHEN ${status} = 'sent' THEN COALESCE(sent_at, now()) ELSE sent_at END
    WHERE id = ${id} ${onlyIf ? sql`AND status = ${onlyIf}` : sql``}`;
}

/** Cliente pula uma oferta da fila (o sender descarta ao recebê-la). */
export async function skipOffer(clientId: number, offerId: number): Promise<boolean> {
  const r = await sql`UPDATE offers SET status = 'skipped' WHERE id = ${offerId} AND client_id = ${clientId} AND status = 'queued'`;
  return r.count > 0;
}

export async function countQueued(clientId: number): Promise<number> {
  const [r] = await sql<{ n: string }[]>`SELECT count(*) AS n FROM offers WHERE client_id = ${clientId} AND status = 'queued'`;
  return Number(r.n);
}

/** A fila descarta mensagens velhas sem avisar: reflete isso no banco. */
export async function expireStaleOffers(olderThanMin: number) {
  await sql`UPDATE offers SET status = 'expired' WHERE status = 'queued' AND created_at < now() - ${`${olderThanMin} minutes`}::interval`;
}

export type OfferListItem = {
  id: number;
  title: string;
  imageUrl: string | null;
  url: string;
  price: number;
  previousPrice: number | null;
  discountPct: number;
  commissionPct: number | null;
  score: number;
  status: OfferStatus;
  source: string;
  affiliateUrl: string;
  bestSeller: boolean;
  createdAt: Date;
  sentAt: Date | null;
  clientName?: string;
};

type ListRow = {
  id: string; title: string; image_url: string | null; url: string; price: string; previous_price: string | null; discount_pct: number;
  commission_pct: string | null; score: string; status: OfferStatus; source: string; affiliate_url: string; best_seller: boolean;
  created_at: Date; sent_at: Date | null; client_name?: string;
};
const toItem = (r: ListRow): OfferListItem => ({
  id: Number(r.id),
  title: r.title,
  imageUrl: r.image_url,
  url: r.url,
  price: Number(r.price),
  previousPrice: r.previous_price === null ? null : Number(r.previous_price),
  discountPct: r.discount_pct,
  commissionPct: r.commission_pct === null ? null : Number(r.commission_pct),
  score: Number(r.score),
  status: r.status,
  source: r.source,
  affiliateUrl: r.affiliate_url,
  bestSeller: r.best_seller,
  createdAt: r.created_at,
  sentAt: r.sent_at,
  clientName: r.client_name,
});

/** Próximas ofertas do cliente, na ordem em que vão sair (a fila é FIFO). */
export async function listUpcoming(clientId: number, limit = 20): Promise<OfferListItem[]> {
  return (
    await sql<ListRow[]>`
      SELECT o.*, p.title, p.image_url, p.url, p.best_seller FROM offers o JOIN products p USING (product_key)
      WHERE o.client_id = ${clientId} AND o.status = 'queued' ORDER BY o.id LIMIT ${limit}`
  ).map(toItem);
}

export async function listRecentSent(clientId: number, limit = 20): Promise<OfferListItem[]> {
  return (
    await sql<ListRow[]>`
      SELECT o.*, p.title, p.image_url, p.url, p.best_seller FROM offers o JOIN products p USING (product_key)
      WHERE o.client_id = ${clientId} AND o.status = 'sent' ORDER BY o.sent_at DESC LIMIT ${limit}`
  ).map(toItem);
}

export async function listCycleOffers(cycleId: number): Promise<OfferListItem[]> {
  return (
    await sql<ListRow[]>`
      SELECT o.*, p.title, p.image_url, p.url, p.best_seller, c.name AS client_name
      FROM offers o JOIN products p USING (product_key) JOIN clients c ON c.id = o.client_id
      WHERE o.cycle_id = ${cycleId} ORDER BY c.name, o.score DESC`
  ).map(toItem);
}

export async function offerStatsToday(clientId?: number) {
  const [r] = await sql<{ created: string; sent: string; queued: string }[]>`
    SELECT count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}) AS created,
           count(*) FILTER (WHERE status = 'sent' AND sent_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}) AS sent,
           count(*) FILTER (WHERE status = 'queued') AS queued
    FROM offers ${clientId ? sql`WHERE client_id = ${clientId}` : sql``}`;
  return { created: Number(r.created), sent: Number(r.sent), queued: Number(r.queued) };
}
