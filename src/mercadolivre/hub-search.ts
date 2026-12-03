/**
 * Vitrine do portal de afiliados ("Produtos selecionados para você"), via API interna
 * POST /affiliate-program/api/hub/search. Cada página traz 18 produtos com preço, preço
 * anterior, % de desconto, % de comissão, selo "MAIS VENDIDO" e vendidos.
 */
import type { MlSession } from './session.js';

const HUB_SEARCH_PATH = '/affiliate-program/api/hub/search?is_affiliate=true&device=desktop';
export const HUB_PAGE_SIZE = 18;

export type HubFilter = { id: 'extra_commission' | 'best_seller'; value: true } | { id: 'category'; value: string };
export type HubSort = 'relevance' | 'lowest_price' | 'highest_price';
export type HubQuery = { search?: string; sort?: HubSort; filters?: HubFilter[]; offset?: number };

export type HubProduct = {
  itemId: string; // MLB123 (anúncio)
  productKey: string; // chave estável p/ dedup: MLBU…/MLB… do produto, ou o item
  url: string; // URL canônica para o gerador de links
  title: string;
  imageUrl: string | null;
  price: number;
  previousPrice: number | null;
  discountPct: number; // 0 se não houver
  commissionPct: number | null;
  extraCommission: boolean;
  bestSeller: boolean;
  highlight: string | null; // ex.: "MAIS VENDIDO"
  soldLabel: string | null; // ex.: "+50mil vendidos"
  rating: number | null; // nota média, ex.: 4.7
};

export async function searchHub(session: MlSession, q: HubQuery): Promise<HubProduct[]> {
  const body = { search: q.search ?? '', sort: q.sort ?? 'relevance', filters: q.filters ?? [], offset: q.offset ?? 0 };
  const res = await session.post<HubResponse>(HUB_SEARCH_PATH, body);
  if (res.status !== 200 || !res.data) throw new Error(`hub/search HTTP ${res.status}: ${res.text.slice(0, 150)}`);
  const cards = res.data.polycard_client_model?.polycards ?? [];
  return cards.map(parseCard).filter((p): p is HubProduct => p !== null);
}

// ---- parsing dos "polycards" -------------------------------------------------

type Component = { type: string; id: string; [k: string]: any };
type Polycard = {
  metadata: { id: string; user_product_id?: string; url: string; type?: string; extra_commission?: string };
  pictures?: { pictures?: { id: string }[] };
  components?: Component[];
};
type HubResponse = { polycard_client_model?: { polycards?: Polycard[] } };

export function parseCard(card: Polycard): HubProduct | null {
  const m = card.metadata;
  if (!m?.id) return null;
  const comp = (id: string) => card.components?.find((c) => c.id === id || c.type === id);

  const priceC = comp('price')?.price;
  const price = num(priceC?.current_price?.value);
  if (price === null) return null;
  const previousPrice = num(priceC?.previous_price?.value);
  const discountFromLabel = Number(String(priceC?.discount_label?.text ?? '').match(/(\d+)\s*%/)?.[1]);
  const discountPct = Number.isFinite(discountFromLabel)
    ? discountFromLabel
    : previousPrice && previousPrice > price
      ? Math.round((1 - price / previousPrice) * 100)
      : 0;

  const chip = comp('affiliates_commission_chip')?.chip;
  const commissionPct = num(String(chip?.label?.text ?? '').replace('%', '').replace(',', '.'));
  const highlight: string | null = comp('highlight')?.highlight?.text ?? null;
  // review_compacted traz a nota ("4.7") e/ou vendidos ("+5mil vendidos")
  const reviewLabels: string[] = (comp('review_compacted')?.review_compacted?.values ?? [])
    .map((v: any) => String(v?.label?.text ?? '').replace(/^[|·\s]+/, '').trim())
    .filter(Boolean);
  const soldLabel = reviewLabels.find((t) => /vendid/i.test(t)) ?? null;
  const rating = num(reviewLabels.find((t) => /^\d([.,]\d)?$/.test(t))?.replace(',', '.'));

  const pictureId = card.pictures?.pictures?.[0]?.id;
  const productKey = (m.user_product_id || m.id).toUpperCase();
  const path = m.url.replace(/^https?:\/\//, '');
  const url = `https://${path}`.split(/[?#]/)[0];

  return {
    itemId: m.id.toUpperCase(),
    productKey,
    url,
    title: comp('title')?.title?.text ?? '',
    imageUrl: pictureId ? `https://http2.mlstatic.com/D_NQ_NP_2X_${pictureId}-F.jpg` : null,
    price,
    previousPrice: previousPrice && previousPrice > price ? previousPrice : null,
    discountPct,
    commissionPct,
    extraCommission: m.extra_commission === 'true',
    bestSeller: /mais vendido/i.test(highlight ?? ''),
    highlight,
    soldLabel,
    rating: rating && rating <= 5 ? rating : null,
  };
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}
