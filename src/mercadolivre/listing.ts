/** Produtos de uma página de busca/lista do Mercado Livre (cards "ui-search-layout__item"). */
import type { MlSession } from './session.js';

export type ListingProduct = { title: string; url: string; price: number | null };

// JS puro em string (o tsx quebra funções TS dentro de page.evaluate)
const LISTING_EXTRACT = `(function () {
  return Array.from(document.querySelectorAll('li.ui-search-layout__item')).map(function (c) {
    var a = c.querySelector('a[href*="/p/MLB"], a[href*="/up/MLBU"], a[href*="MLB-"]');
    var t = c.querySelector('.poly-component__title, h2, h3');
    var f = c.querySelector('.poly-price__current .andes-money-amount__fraction, .andes-money-amount__fraction');
    var cents = c.querySelector('.poly-price__current .andes-money-amount__cents');
    return a && t ? { title: t.textContent.trim(), url: a.href, price: f ? Number(f.textContent.replace(/\\D/g, '') + '.' + (cents ? cents.textContent.replace(/\\D/g, '') : '0')) : null } : null;
  }).filter(Boolean);
})()`;

/** Os primeiros N produtos de uma busca do ML (vazio se não houver). */
export async function fetchListingProducts(session: MlSession, url: string, n = 3): Promise<ListingProduct[]> {
  return session.withPage(async (page) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const items = (await page.evaluate(LISTING_EXTRACT)) as ListingProduct[];
    const seen = new Set<string>();
    return items.filter((i) => !seen.has(i.url.split('?')[0]) && seen.add(i.url.split('?')[0])).slice(0, n);
  });
}
