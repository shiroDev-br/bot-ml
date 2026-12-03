/**
 * Árvore de categorias da vitrine de afiliados: 24 categorias principais (as mesmas do filtro
 * "category" do hub/search) + 1 nível de subcategorias (api.mercadolibre.com/categories/{id},
 * gerado em 2026-11-19). O filtro do hub/search aceita os dois níveis.
 */
import tree from './categories.json' with { type: 'json' };

export type Category = { id: string; name: string; children: { id: string; name: string }[] };

export const CATEGORY_TREE: Category[] = tree;

const byId = new Map<string, { name: string; parent: string | null }>();
for (const top of CATEGORY_TREE) {
  byId.set(top.id, { name: top.name, parent: null });
  for (const c of top.children) byId.set(c.id, { name: c.name, parent: top.id });
}

export const TOP_CATEGORY_IDS = CATEGORY_TREE.map((c) => c.id);

export const isKnownCategory = (id: string) => byId.has(id);

/** "Celulares e Smartphones" ou "Celulares e Telefones › Celulares e Smartphones" (full). */
export function categoryName(id: string, full = false): string {
  const c = byId.get(id);
  if (!c) return id;
  if (!full || !c.parent) return c.name;
  return `${byId.get(c.parent)!.name} › ${c.name}`;
}

/** A categoria e suas subcategorias (um produto achado numa subcategoria também é da principal). */
export function withChildren(id: string): string[] {
  const top = CATEGORY_TREE.find((c) => c.id === id);
  return top ? [id, ...top.children.map((c) => c.id)] : [id];
}

/** Categoria principal de um id (a própria, se já for principal). */
export const topCategoryOf = (id: string) => byId.get(id)?.parent ?? id;
