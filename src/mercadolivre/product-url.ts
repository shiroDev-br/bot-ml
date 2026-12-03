/**
 * Normaliza entradas (URL de produto, URL de anúncio, ID MLB) para a URL que mandamos ao
 * gerador de links. Remove rastreamento de terceiros para o link sair limpo e o cache bater.
 */
export type NormalizedUrl =
  | { ok: true; url: string; key: string; kind: 'catalog' | 'item' | 'page' }
  | { ok: false; input: string; reason: 'needs_resolution' | 'not_mercadolivre' | 'invalid' };

const ML_HOST = /(^|\.)mercadoli(vre|bre)\.com\.br$/;
const SHORT_HOSTS = /^(meli\.la|mercadolivre\.com|mercadolibre\.com)$/; // links curtos de outros afiliados

export function normalizeProductUrl(input: string): NormalizedUrl {
  const raw = input.trim();

  // ID puro: MLB123456789 ou MLB-123456789
  const bareId = raw.match(/^MLB-?(\d{6,})$/i);
  if (bareId) return item(bareId[1]);

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, input: raw, reason: 'invalid' };
  }
  if (SHORT_HOSTS.test(u.host) && !ML_HOST.test(u.host)) return { ok: false, input: raw, reason: 'needs_resolution' };
  if (!ML_HOST.test(u.host)) return { ok: false, input: raw, reason: 'not_mercadolivre' };

  // Produto de catálogo: .../p/MLB12345
  const catalog = u.pathname.match(/\/p\/(MLB\d+)/i);
  if (catalog) {
    const id = catalog[1].toUpperCase();
    return { ok: true, url: `https://www.mercadolivre.com.br/p/${id}`, key: id, kind: 'catalog' };
  }
  // "User product": .../up/MLBU12345
  const userProduct = u.pathname.match(/\/up\/(MLBU\d+)/i);
  if (userProduct) {
    const id = userProduct[1].toUpperCase();
    return { ok: true, url: `https://www.mercadolivre.com.br/up/${id}`, key: id, kind: 'catalog' };
  }
  // Anúncio: produto.mercadolivre.com.br/MLB-12345-slug  (ou ?item_id / wid=MLB123)
  const itemPath = u.pathname.match(/\/MLB-?(\d{6,})/i);
  if (itemPath) return item(itemPath[1]);
  const itemParam = (u.searchParams.get('item_id') ?? u.searchParams.get('wid') ?? '').match(/^MLB-?(\d{6,})$/i);
  if (itemParam) return item(itemParam[1]);

  // Outras páginas do ML (listas, ofertas, lojas): mantém a URL, só tira o fragmento
  u.hash = '';
  return { ok: true, url: u.toString(), key: u.toString(), kind: 'page' };
}

function item(digits: string): NormalizedUrl {
  return { ok: true, url: `https://produto.mercadolivre.com.br/MLB-${digits}`, key: `MLB${digits}`, kind: 'item' };
}
