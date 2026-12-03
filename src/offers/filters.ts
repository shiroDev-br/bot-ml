/**
 * Filtros de oferta de cada cliente (coluna clients.filters, jsonb).
 * O coletor descobre produtos com consultas "etiquetadas" (tags) e cada cliente
 * escolhe o que quer a partir dessas tags + regras de preço/desconto/comissão.
 */
import { isKnownCategory, withChildren } from '../mercadolivre/categories.js';

export type ClientFilters = {
  /** Categorias/subcategorias (ids MLB…). Vazio = todas. */
  categories: string[];
  /** Termos buscados na vitrine para este cliente (ex.: "air fryer"). */
  keywords: string[];
  /** Produto cujo título contém algum destes termos é descartado. */
  excludeWords: string[];
  minDiscountPct: number;
  minPrice: number;
  maxPrice: number | null;
  minCommissionPct: number;
  onlyBestSellers: boolean;
  /** Com categorias/palavras escolhidas: incluir também os destaques gerais (comissão extra, mais vendidos)? */
  includeFeatured: boolean;
  /** Categorias em destaque: buscadas todo ciclo e com prioridade no ranking (sem excluir as outras). */
  priorityCategories: string[];
};

export const DEFAULT_FILTERS: ClientFilters = {
  categories: [],
  keywords: [],
  excludeWords: [],
  minDiscountPct: 15,
  minPrice: 10,
  maxPrice: null,
  minCommissionPct: 0,
  onlyBestSellers: false,
  includeFeatured: false,
  priorityCategories: [],
};

const MAX_LIST = 60;
const cleanList = (v: unknown, max = MAX_LIST) =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter((x) => x.length > 0 && x.length <= 60))].slice(0, max)
    : [];
const numIn = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** Valida/normaliza o que vem do banco ou do formulário (nunca confia no formato). */
export function parseFilters(raw: unknown): ClientFilters {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const maxPrice = r.maxPrice === null || r.maxPrice === undefined || r.maxPrice === '' ? null : numIn(r.maxPrice, 1, 1_000_000, 0) || null;
  return {
    categories: cleanList(r.categories)
      .map((c) => c.toUpperCase())
      .filter(isKnownCategory),
    keywords: cleanList(r.keywords, 15),
    excludeWords: cleanList(r.excludeWords),
    minDiscountPct: numIn(r.minDiscountPct, 0, 95, DEFAULT_FILTERS.minDiscountPct),
    minPrice: numIn(r.minPrice, 0, 1_000_000, DEFAULT_FILTERS.minPrice),
    maxPrice,
    minCommissionPct: numIn(r.minCommissionPct, 0, 50, 0),
    onlyBestSellers: r.onlyBestSellers === true || r.onlyBestSellers === 'on',
    includeFeatured: r.includeFeatured === true || r.includeFeatured === 'on',
    priorityCategories: cleanList(r.priorityCategories, 12)
      .map((c) => c.toUpperCase())
      .filter(isKnownCategory),
  };
}

export const FEED_TAGS = ['feed:extra_commission', 'feed:best_seller'] as const;
export const categoryTag = (id: string) => `cat:${id}`;
export const keywordTag = (term: string) => `q:${term.toLowerCase()}`;
/** produtos da lista do ML do cliente */
export const listTag = (clientId: number) => `list:${clientId}`;

/**
 * Tags que interessam ao cliente; `null` = qualquer produto do catálogo.
 * Escolher uma categoria principal inclui as subcategorias dela.
 */
export function wantedTags(f: ClientFilters): string[] | null {
  if (!f.categories.length && !f.keywords.length) return null;
  const tags = new Set<string>();
  for (const c of f.categories) for (const id of withChildren(c)) tags.add(categoryTag(id));
  for (const k of f.keywords) tags.add(keywordTag(k));
  for (const c of f.priorityCategories) for (const id of withChildren(c)) tags.add(categoryTag(id));
  if (f.includeFeatured) FEED_TAGS.forEach((t) => tags.add(t));
  return [...tags];
}

/** Tags das categorias em destaque (null = nenhuma). */
export function priorityTags(f: ClientFilters): string[] | null {
  if (!f.priorityCategories.length) return null;
  return [...new Set(f.priorityCategories.flatMap((c) => withChildren(c).map(categoryTag)))];
}
