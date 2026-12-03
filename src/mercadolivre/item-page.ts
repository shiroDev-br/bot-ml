/**
 * Dados de UM produto a partir da página dele (para envios manuais: o link colado não traz
 * título/foto/preço). Usa og:title/og:image e o bloco de preço da página do produto.
 */
import type { HubProduct } from './hub-search.js';
import { normalizeProductUrl } from './product-url.js';
import type { MlSession } from './session.js';

type Raw = { final: string; canonical: string | null; title: string | null; image: string | null; price: number | null; previous: number | null; discount: string | null };

// JS puro em string: o tsx injeta helpers (__name) em funções TS dentro de page.evaluate e quebra.
const EXTRACT = `(function () {
  function amount(el) {
    if (!el) return null;
    var f = el.querySelector('.andes-money-amount__fraction');
    var c = el.querySelector('.andes-money-amount__cents');
    return f ? Number(f.textContent.replace(/\\D/g, '') + '.' + (c ? c.textContent.replace(/\\D/g, '') : '0')) : null;
  }
  function meta(k) { var m = document.querySelector('meta[property="og:' + k + '"]'); return m ? m.content : null; }
  var can = document.querySelector('link[rel=canonical]');
  var disc = document.querySelector('.ui-pdp-price__second-line .andes-money-amount__discount');
  return {
    final: location.href, canonical: can ? can.href : null, title: meta('title'), image: meta('image'),
    price: amount(document.querySelector('.ui-pdp-price__second-line')),
    previous: amount(document.querySelector('.ui-pdp-price__original-value')),
    discount: disc ? disc.textContent : null
  };
})()`;

/** Foto em JPG no tamanho que usamos nas ofertas (o og:image vem em .webp, que o WhatsApp não mostra bem). */
export function jpgImage(url: string | null): string | null {
  const id = url?.match(/D_(?:NQ_NP_)?(?:2X_)?(\d+-[A-Z]{3}\d+_\d+)/)?.[1];
  return id ? `https://http2.mlstatic.com/D_NQ_NP_2X_${id}-F.jpg` : url;
}

/** Título sem o sufixo " - R$ 91,78" que o og:title traz. */
export const cleanTitle = (t: string) => t.replace(/\s+-\s+R\$\s*[\d.,]+\s*$/, '').trim();

export function rawToProduct(raw: Raw, productUrl: string, key: string): HubProduct | null {
  if (!raw.title || !raw.price) return null;
  const previous = raw.previous && raw.previous > raw.price ? raw.previous : null;
  const fromLabel = Number(raw.discount?.match(/(\d+)\s*%/)?.[1]);
  const discountPct = Number.isFinite(fromLabel) ? fromLabel : previous ? Math.round((1 - raw.price / previous) * 100) : 0;
  const wid = new URL(raw.final).searchParams.get('wid') ?? raw.final.match(/MLB-?(\d{6,})/)?.[1];
  return {
    itemId: wid ? `MLB${wid.replace(/^MLB/, '')}` : key,
    productKey: key,
    url: productUrl,
    title: cleanTitle(raw.title),
    imageUrl: jpgImage(raw.image),
    price: raw.price,
    previousPrice: previous,
    discountPct,
    commissionPct: null,
    extraCommission: false,
    bestSeller: false,
    highlight: null,
    soldLabel: null,
    rating: null,
  };
}

/** Abre a página do produto na sessão e devolve os dados (null se indisponível/sem preço). */
export async function fetchItem(session: MlSession, productUrl: string, key: string): Promise<HubProduct | null> {
  return session.withPage(async (page) => {
    await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    return rawToProduct((await page.evaluate(EXTRACT)) as Raw, productUrl, key);
  });
}

const PRODUCT_LINK = 'a[href*="/p/MLB"], a[href*="/up/MLBU"], a[href*="produto.mercadolivre.com.br/MLB-"]';

/**
 * Link curto de afiliado (meli.la etc.): segue o redirecionamento no navegador.
 * O meli.la NÃO cai no produto: cai na página de afiliado de quem gerou o link
 * (/social/<etiqueta>?ref=…), que mostra o produto compartilhado como o PRIMEIRO card.
 */
export async function resolveShortLink(session: MlSession, input: string) {
  return session.withPage(async (page) => {
    await page.goto(input, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const direct = normalizeProductUrl(page.url());
    if (direct.ok && direct.kind !== 'page') return direct;
    const first = await page
      .waitForSelector(PRODUCT_LINK, { timeout: 15_000 })
      .then((el) => el.getAttribute('href'))
      .catch(() => null);
    return first ? normalizeProductUrl(new URL(first, page.url()).toString()) : direct;
  });
}
