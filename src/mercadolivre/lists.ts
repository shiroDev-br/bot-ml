/**
 * Listas de produtos da conta do ML ("Favoritos" → listas de afiliado, ex.: "Lista Nazaré Ranch").
 *
 * Não há API pública: as páginas da conta embutem o estado num objeto JS com os mesmos "polycards"
 * da vitrine de afiliados (lidos por parseCard). A lista pagina de 32 em 32 (`?page=N`).
 *  - índice das listas: myaccount.mercadolivre.com.br/bookmarks/list  → "lists":[{id,name,…}]
 *  - itens:             myaccount.mercadolivre.com.br/bookmarks/wishlist/hub/detail/<id>?page=N
 */
import { normalize } from '../offers/score.js';
import { parseCard, type HubProduct } from './hub-search.js';
import type { MlSession } from './session.js';

const LISTS_PAGE = 'https://myaccount.mercadolivre.com.br/bookmarks/list';
const listPage = (id: string, page: number) => `https://myaccount.mercadolivre.com.br/bookmarks/wishlist/hub/detail/${id}${page > 1 ? `?page=${page}` : ''}`;
const MAX_PAGES = 6; // até ~190 produtos

/** Todos os arrays JSON que aparecem como `"<key>":[ … ]` no HTML (colchetes balanceados). */
export function extractJsonArrays(html: string, key: string): unknown[][] {
  const out: unknown[][] = [];
  const marker = `"${key}":[`;
  let i = 0;
  while ((i = html.indexOf(marker, i)) >= 0) {
    const start = i + marker.length - 1;
    let j = start;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (; j < html.length; j++) {
      const c = html[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '[') depth++;
      else if (c === ']' && --depth === 0) break;
    }
    try {
      out.push(JSON.parse(html.slice(start, j + 1)));
    } catch {
      // trecho que não é JSON puro: ignora
    }
    i = j;
  }
  return out;
}

export type MlList = { id: string; name: string; total: number | null };

export function parseLists(html: string): MlList[] {
  const lists = new Map<string, MlList>();
  for (const arr of extractJsonArrays(html, 'lists'))
    for (const l of arr as { id?: unknown; name?: unknown; elements?: { total?: unknown } }[])
      if (typeof l?.id === 'string' && typeof l?.name === 'string')
        lists.set(l.id, { id: l.id, name: l.name, total: typeof l.elements?.total === 'number' ? l.elements.total : null });
  return [...lists.values()];
}

/** Lista cujo nome bate com o informado (ignora acentos/maiúsculas; exato > contém). */
export function matchList(lists: MlList[], wanted: string): MlList | null {
  const w = normalize(wanted.trim());
  if (!w) return null;
  return lists.find((l) => normalize(l.name) === w) ?? lists.find((l) => normalize(l.name).includes(w) || w.includes(normalize(l.name))) ?? null;
}

export function parseListProducts(html: string): { products: HubProduct[]; pageCount: number } {
  const products = extractJsonArrays(html, 'polycards')
    .flat()
    .map((c) => parseCard(c as Parameters<typeof parseCard>[0]))
    .filter((p): p is HubProduct => p !== null);
  const pageCount = Number(html.match(/"paging":\{[^}]*"pageCount":(\d+)/)?.[1] ?? 1);
  return { products, pageCount };
}

export class ListNotFoundError extends Error {
  name = 'ListNotFoundError';
}

/** Produtos da lista com esse nome na conta da sessão (sem os indisponíveis, que vêm sem preço). */
export async function fetchListProducts(session: MlSession, listName: string): Promise<{ list: MlList; products: HubProduct[] }> {
  return session.withPage(async (page) => {
    await page.goto(LISTS_PAGE, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const lists = parseLists(await page.content());
    const list = matchList(lists, listName);
    if (!list) throw new ListNotFoundError(`lista "${listName}" não encontrada na conta (listas: ${lists.map((l) => l.name).join(', ') || 'nenhuma'})`);

    const byKey = new Map<string, HubProduct>();
    for (let n = 1, pages = 1; n <= Math.min(pages, MAX_PAGES); n++) {
      await page.goto(listPage(list.id, n), { waitUntil: 'domcontentloaded', timeout: 45_000 });
      const r = parseListProducts(await page.content());
      pages = r.pageCount;
      for (const p of r.products) byKey.set(p.productKey, p);
      await page.waitForTimeout(800 + Math.random() * 700); // ritmo de pessoa
    }
    return { list, products: [...byKey.values()] };
  });
}
