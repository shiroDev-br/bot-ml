/**
 * Cupons com código do Mercado Livre publicados no Promobit (comunidade de promoções), lidos da
 * página pública https://www.promobit.com.br/cupons/loja/mercado-livre/ — os dados vêm prontos no
 * __NEXT_DATA__ (props.pageProps.serverCoupons.coupons).
 * O Pelando tem o mesmo conteúdo, mas bloqueia (Cloudflare) acesso de IP de datacenter: não usar.
 */
import type { Page } from 'playwright';

export const PROMOBIT_PAGE = 'https://www.promobit.com.br/cupons/loja/mercado-livre/';

export type CouponCode = {
  code: string;
  title: string;
  discount: string | null;
  discountOn: string | null;
  instructions: string | null;
  validUntil: Date | null;
  publishedAt: Date | null;
  sourceUrl: string | null;
};

type Raw = {
  couponCode?: string | null;
  couponTitle?: string;
  couponDiscountShort?: string;
  couponDiscountValue?: string;
  couponDiscountOn?: string;
  couponInstructions?: string;
  couponStatusName?: string;
  couponPublished?: string;
  couponUntil?: string;
  couponUrl?: string;
  storeSlug?: string;
  visibility?: string;
};

/** Códigos exclusivos de outras plataformas de cupom (divulgação delas): não repassar. */
const PARTNER = /PROMOBIT|MELIUZ|PELANDO|CUPONOMIA|PECHINCHOU|GATRY|PICPAY|INTER|NUBANK/i;

const date = (s?: string) => {
  const d = s ? new Date(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

export function parsePromobit(html: string, now = new Date()): CouponCode[] {
  const json = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!json) return [];
  let raw: Raw[] = [];
  try {
    raw = JSON.parse(json)?.props?.pageProps?.serverCoupons?.coupons ?? [];
  } catch {
    return [];
  }
  const out = new Map<string, CouponCode>();
  for (const c of raw) {
    const code = c.couponCode?.trim().toUpperCase();
    if (!code || !/^[A-Z0-9_-]{3,30}$/.test(code) || PARTNER.test(code)) continue;
    if (c.storeSlug !== 'mercado-livre' || c.couponStatusName !== 'APPROVED' || (c.visibility && c.visibility !== 'ALL')) continue;
    const validUntil = date(c.couponUntil);
    if (validUntil && validUntil <= now) continue;
    if (out.has(code)) continue;
    out.set(code, {
      code,
      title: (c.couponTitle ?? '').replace(/^Cupom Mercado Livre:\s*/i, '').trim() || code,
      discount: c.couponDiscountShort?.trim() || c.couponDiscountValue?.trim() || null,
      discountOn: c.couponDiscountOn?.trim() || null,
      instructions: c.couponInstructions?.trim() || null,
      validUntil,
      publishedAt: date(c.couponPublished),
      sourceUrl: c.couponUrl ? new URL(c.couponUrl, 'https://www.promobit.com.br').toString() : null,
    });
  }
  return [...out.values()];
}

export async function fetchPromobitCoupons(page: Page): Promise<CouponCode[]> {
  await page.goto(PROMOBIT_PAGE, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  return parsePromobit(await page.content());
}

/** Condições curtas para a mensagem ("acima de R$ 199 · máx. R$ 100"), tiradas das instruções. */
export function shortConditions(instructions: string | null): string | null {
  if (!instructions) return null;
  const parts: string[] = [];
  const MONEY = '(\\d{1,3}(?:\\.\\d{3})*(?:,\\d{2})?)';
  const min = instructions.match(new RegExp(`(?:a partir de|acima de)\\s*R\\$\\s*${MONEY}`, 'i'))?.[1];
  const cap = instructions.match(new RegExp(`(?:m[aá]ximo de|limitado a|at[eé])\\s*R\\$\\s*${MONEY}`, 'i'))?.[1];
  if (min && min !== '1') parts.push(`acima de R$ ${min}`);
  if (cap) parts.push(`máx. R$ ${cap}`);
  return parts.length ? parts.join(' · ') : null;
}
