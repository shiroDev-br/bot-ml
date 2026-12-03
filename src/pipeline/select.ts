/**
 * Seleção por cliente: do catálogo recente, o que passa nos filtros dele, ordenado por score.
 * Também usado pelo painel para mostrar "quantos produtos passariam com estes filtros".
 */
import { selectPool, type PoolProduct } from '../db/repos/catalog.js';
import type { Client } from '../db/repos/clients.js';
import { listTag, priorityTags, wantedTags, type ClientFilters } from '../offers/filters.js';

const PRIORITY_BONUS = 25;
import { scoreOffer } from '../offers/score.js';
import { collectorConfig } from '../shared/config.js';

export type Candidate = PoolProduct & { score: number; reasons: string[] };

export async function rankCandidates(client: Pick<Client, 'id' | 'repostCooldownDays' | 'noSameDayRepeat'>, filters: ClientFilters): Promise<Candidate[]> {
  const pool = await selectPool({
    clientId: client.id,
    tags: wantedTags(filters),
    freshMin: collectorConfig().poolFreshMin,
    minDiscountPct: filters.minDiscountPct,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    cooldownDays: client.repostCooldownDays,
    noSameDay: client.noSameDayRepeat,
    boostTags: priorityTags(filters),
  });
  const out: Candidate[] = [];
  for (const p of pool) {
    const s = scoreOffer(p, filters);
    if (!('score' in s)) continue;
    // categoria em destaque: compensa a comissão menor (eletrônicos/eletrodomésticos costumam pagar menos)
    out.push(p.boosted ? { ...p, score: s.score + PRIORITY_BONUS, reasons: [...s.reasons, 'categoria em destaque'] } : { ...p, score: s.score, reasons: s.reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Quantas ofertas novas o cliente consegue enviar até o próximo ciclo (as que sobrassem
 * expirariam na fila). Desconta o que já está na fila.
 */
export function offerBudget(client: Pick<Client, 'delayMinSec' | 'delayMaxSec'>, queued: number): number {
  const cfg = collectorConfig();
  const avgDelaySec = (client.delayMinSec + client.delayMaxSec) / 2;
  const capacity = Math.ceil((cfg.intervalMin * 60) / avgDelaySec) + 1;
  return Math.max(0, Math.min(cfg.maxOffersPerClientCycle, capacity) - queued);
}

/**
 * Itens da lista do ML do cliente que podem sair agora: entram MESMO SEM DESCONTO (o cliente
 * escolheu a dedo), respeitando só o cooldown de repetição. Os com desconto vêm primeiro.
 */
export async function listCandidates(client: Pick<Client, 'id' | 'repostCooldownDays' | 'noSameDayRepeat'>, limit: number): Promise<Candidate[]> {
  const pool = await selectPool({
    clientId: client.id,
    tags: [listTag(client.id)],
    freshMin: collectorConfig().poolFreshMin,
    minDiscountPct: 0,
    minPrice: 0,
    maxPrice: null,
    cooldownDays: client.repostCooldownDays,
    noSameDay: client.noSameDayRepeat,
  });
  return pool
    .filter((p) => p.title && p.imageUrl)
    .sort((a, b) => b.discountPct - a.discountPct || Math.random() - 0.5)
    .slice(0, limit)
    .map((p) => ({ ...p, score: 100 + p.discountPct, reasons: ['da lista do cliente'] }));
}
