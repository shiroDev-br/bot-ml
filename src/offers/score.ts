/**
 * Filtro fino + pontuação das ofertas de um cliente. Quanto maior o score, antes a oferta sai.
 * Pesos simples e explícitos — ajustar aqui conforme os resultados (cliques/vendas).
 */
import type { ClientFilters } from './filters.js';

export type ScoreInput = {
  title: string;
  imageUrl: string | null;
  price: number;
  discountPct: number;
  commissionPct: number | null;
  bestSeller: boolean;
  /** menor preço visto em 30 dias (inclui o atual) e quantas mudanças de preço houve */
  minPrice30d: number | null;
  changes30d: number;
};

export type Scored = { score: number; reasons: string[] } | { rejected: string };

export function scoreOffer(p: ScoreInput, f: ClientFilters): Scored {
  if (!p.title || !p.imageUrl) return { rejected: 'sem título/imagem' };
  if (p.price < f.minPrice) return { rejected: `preço < R$${f.minPrice}` };
  if (f.maxPrice !== null && p.price > f.maxPrice) return { rejected: `preço > R$${f.maxPrice}` };
  if (p.discountPct < f.minDiscountPct) return { rejected: `desconto ${p.discountPct}% < ${f.minDiscountPct}%` };
  if ((p.commissionPct ?? 0) < f.minCommissionPct) return { rejected: `comissão < ${f.minCommissionPct}%` };
  if (f.onlyBestSellers && !p.bestSeller) return { rejected: 'não é mais vendido' };
  const title = normalize(p.title);
  const banned = f.excludeWords.find((w) => title.includes(normalize(w)));
  if (banned) return { rejected: `palavra bloqueada: ${banned}` };

  const reasons: string[] = [`${p.discountPct}% off`];
  let score = p.discountPct;
  if (p.commissionPct) {
    score += p.commissionPct * 1.5;
    reasons.push(`comissão ${p.commissionPct}%`);
  }
  if (p.bestSeller) {
    score += 10;
    reasons.push('mais vendido');
  }
  // Histórico próprio (só vale depois de algumas leituras do mesmo produto)
  if (p.minPrice30d !== null && p.changes30d >= 2) {
    if (p.price <= p.minPrice30d) {
      score += 10;
      reasons.push('menor preço em 30d');
    } else if (p.minPrice30d < p.price * 0.97) {
      score -= 25; // já esteve mais barato há pouco: "desconto" atual é fraco/fake
      reasons.push(`já custou R$${p.minPrice30d}`);
    }
  }
  return { score: Math.round(score * 100) / 100, reasons };
}

/** minúsculas e sem acento, para comparar palavras bloqueadas */
export const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
