/**
 * Descoberta (compartilhada por todos os clientes): monta as consultas do ciclo e alimenta o
 * catálogo. Cada consulta tem uma tag (cat:…, q:…, feed:…) gravada em product_tags — é assim que
 * cada cliente acha "os produtos das categorias dele" depois.
 *
 * Por ciclo:
 *  - destaques gerais: comissão extra e mais vendidos (sempre);
 *  - consultas direcionadas: categorias/palavras escolhidas pelos clientes, em rodízio
 *    (cursor em kv_state), variando a página a cada volta completa;
 *  - categorias gerais em rodízio, se algum cliente aceita "todas as categorias".
 */
import { getState, setState } from '../db/client.js';
import { upsertProduct } from '../db/repos/catalog.js';
import type { Client } from '../db/repos/clients.js';
import { TOP_CATEGORY_IDS } from '../mercadolivre/categories.js';
import { HUB_PAGE_SIZE, searchHub, type HubQuery } from '../mercadolivre/hub-search.js';
import type { MlSession } from '../mercadolivre/session.js';
import { categoryTag, keywordTag } from '../offers/filters.js';
import { collectorConfig } from '../shared/config.js';
import type { Logger } from '../shared/log.js';

export type PlannedQuery = { tag: string; query: HubQuery };

const PAGES_PER_TARGET = 3; // varia a página (0, 18, 36) a cada volta do rodízio

export async function planQueries(clients: Client[]): Promise<PlannedQuery[]> {
  const cfg = collectorConfig();
  const q: PlannedQuery[] = [];

  for (let i = 0; i < cfg.pagesExtraCommission; i++)
    q.push({ tag: 'feed:extra_commission', query: { filters: [{ id: 'extra_commission', value: true }], offset: i * HUB_PAGE_SIZE } });
  for (let i = 0; i < cfg.pagesBestSeller; i++)
    q.push({ tag: 'feed:best_seller', query: { filters: [{ id: 'best_seller', value: true }], offset: i * HUB_PAGE_SIZE } });

  // alvos direcionados (união de todos os clientes)
  const targets = new Map<string, HubQuery>();
  for (const c of clients) {
    for (const cat of c.filters.categories) targets.set(categoryTag(cat), { filters: [{ id: 'category', value: cat }] });
    for (const kw of c.filters.keywords) targets.set(keywordTag(kw), { search: kw });
  }
  const list = [...targets.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (list.length) {
    const cursor = await getState<number>('collector.targetCursor', 0);
    const n = Math.min(cfg.targetedQueriesPerCycle, list.length * PAGES_PER_TARGET);
    for (let i = 0; i < n; i++) {
      const k = cursor + i;
      const [tag, query] = list[k % list.length];
      const page = Math.floor(k / list.length) % PAGES_PER_TARGET;
      q.push({ tag, query: { ...query, offset: page * HUB_PAGE_SIZE } });
    }
    await setState('collector.targetCursor', (cursor + n) % (list.length * PAGES_PER_TARGET));
  }

  // categorias em destaque: todo ciclo (página 1) — fora do rodízio
  const priority = [...new Set(clients.flatMap((c) => c.filters.priorityCategories))].slice(0, 10);
  for (const cat of priority) q.push({ tag: categoryTag(cat), query: { filters: [{ id: 'category', value: cat }] } });

  // clientes sem filtro de categoria querem "de tudo": rodízio pelas categorias principais
  if (clients.some((c) => !c.filters.categories.length && !c.filters.keywords.length)) {
    const cursor = await getState<number>('collector.categoryCursor', 0);
    for (let i = 0; i < cfg.generalCategoriesPerCycle; i++) {
      const cat = TOP_CATEGORY_IDS[(cursor + i) % TOP_CATEGORY_IDS.length];
      q.push({ tag: categoryTag(cat), query: { filters: [{ id: 'category', value: cat }] } });
    }
    await setState('collector.categoryCursor', (cursor + cfg.generalCategoriesPerCycle) % TOP_CATEGORY_IDS.length);
  }
  return q;
}

export type DiscoveryResult = { queries: number; fetched: number; unique: number };

export async function discover(session: MlSession, queries: PlannedQuery[], log: Logger): Promise<DiscoveryResult> {
  const seen = new Set<string>();
  let fetched = 0;
  for (const { tag, query } of queries) {
    try {
      const page = await searchHub(session, query);
      fetched += page.length;
      for (const p of page) {
        seen.add(p.productKey);
        await upsertProduct(p, tag);
      }
    } catch (e) {
      if ((e as Error).name === 'SessionExpiredError') throw e;
      log.warn(`falha na consulta ${tag}: ${(e as Error).message}`);
    }
  }
  return { queries: queries.length, fetched, unique: seen.size };
}
