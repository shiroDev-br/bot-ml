/**
 * Um ciclo do coletor:
 *   1. descoberta compartilhada (com a sessão de qualquer conta válida) → catálogo + tags
 *   2. para cada cliente: filtra/pontua o catálogo, respeita o orçamento de envio,
 *      gera os links NA CONTA DELE, grava a oferta e publica na fila de cada chip dele.
 * Um Chromium só; uma conta (contexto) aberta por vez.
 */
import { upsertProduct } from '../db/repos/catalog.js';
import { listActiveClients, recordListSync, type Client } from '../db/repos/clients.js';
import { finishCycle, startCycle } from '../db/repos/cycles.js';
import { getAccountByClient, listUsableAccounts, markAccountExpired, markAccountOk, type MlAccount } from '../db/repos/ml-accounts.js';
import { countQueued, insertOffer } from '../db/repos/offers.js';
import { activeNumberIds } from '../db/repos/whatsapp.js';
import { AffiliateLinkGenerator } from '../mercadolivre/linkgen.js';
import { fetchListProducts } from '../mercadolivre/lists.js';
import { topCategoryOf } from '../mercadolivre/categories.js';
import { couponCategories } from '../coupons/categories.js';
import { checkCodes, couponListingUrl } from '../mercadolivre/coupon-code.js';
import { fetchListingProducts } from '../mercadolivre/listing.js';
import { fetchPromobitCoupons } from '../coupons/promobit.js';
import { claimCodesForClient, codesToCheck, saveCodeCheck, saveCouponProducts, upsertCouponCodes, withoutProducts } from '../db/repos/coupons.js';
import { categoryTag, listTag } from '../offers/filters.js';
import { MlBrowser, SessionExpiredError, type MlSession } from '../mercadolivre/session.js';
import { publishToNumber } from '../queue/rabbit.js';
import { errMsg, type Logger } from '../shared/log.js';
import { withinHours } from '../shared/time.js';
import { discover, planQueries } from './discovery.js';
import { listCandidates, offerBudget, rankCandidates, type Candidate } from './select.js';

export type ClientResult = { clientId: number; name: string; published: number; candidates: number; note?: string };
export type CycleSummary = { queries: number; fetched: number; unique: number; candidates: number; published: number; clients: ClientResult[] };

export async function runCycle(log: Logger, opts: { dryRun?: boolean } = {}): Promise<CycleSummary> {
  const cycleId = opts.dryRun ? null : await startCycle();
  const browser = await MlBrowser.launch();
  const opened = new Map<number, MlSession>(); // accountId → sessão (fecha no fim)
  try {
    const clients = await listActiveClients();
    const discovery = await openFirstWorking(browser, await listUsableAccounts(), log);
    if (!discovery) throw new SessionExpiredError('Nenhuma conta do Mercado Livre conectada e válida.');
    opened.set(discovery.account.id, discovery.session);

    // cupons com código (Promobit), só se algum cliente usa
    if (clients.some((c) => c.couponsEnabled)) {
      // validação reveza entre as contas: o ML bloqueia (403) uma conta com muitas tentativas seguidas
      const otherSessions = async function* () {
        for (const acc of await listUsableAccounts()) {
          if (acc.id === discovery.account.id) continue;
          const open = opened.get(acc.id);
          if (open) {
            yield open;
            continue;
          }
          try {
            const s = await browser.open(acc.id);
            opened.set(acc.id, s);
            yield s;
          } catch (e) {
            if (!(e instanceof SessionExpiredError)) throw e;
            await markAccountExpired(acc.id, e.message);
          }
        }
      };
      await refreshCouponCodes(discovery.session, otherSessions, log);
    }

    // reserva dos cupons: primeiro quem tem categorias (fica com os códigos do tema dele), depois o resto
    await claimCouponsFairly(clients, log);

    const queries = await planQueries(clients);
    const d = await discover(discovery.session, queries, log);
    log.info(`descoberta: ${d.queries} consultas, ${d.fetched} cards, ${d.unique} produtos (conta #${discovery.account.id})`);

    const results: ClientResult[] = [];
    for (const client of clients) {
      try {
        results.push(await processClient(client, { browser, opened, cycleId, dryRun: Boolean(opts.dryRun), log }));
      } catch (e) {
        log.error(`cliente ${client.name}: ${errMsg(e)}`, e instanceof SessionExpiredError ? undefined : e);
        results.push({ clientId: client.id, name: client.name, published: 0, candidates: 0, note: errMsg(e) });
      }
    }

    const summary: CycleSummary = {
      ...d,
      candidates: results.reduce((s, r) => s + r.candidates, 0),
      published: results.reduce((s, r) => s + r.published, 0),
      clients: results,
    };
    if (cycleId) {
      const notes = results.filter((r) => r.note).map((r) => `${r.name}: ${r.note}`);
      await finishCycle(cycleId, {
        status: 'ok', queries: d.queries, fetched: d.fetched, unique: d.unique, candidates: summary.candidates,
        published: summary.published, error: notes.length ? notes.join(' · ') : null,
      });
    }
    return summary;
  } catch (e) {
    if (cycleId) await finishCycle(cycleId, { status: e instanceof SessionExpiredError ? 'session_expired' : 'error', error: errMsg(e) });
    throw e;
  } finally {
    for (const s of opened.values()) await s.close();
    await browser.close();
  }
}

type Ctx = { browser: MlBrowser; opened: Map<number, MlSession>; cycleId: number | null; dryRun: boolean; log: Logger };

/** Quantos itens da lista do ML do cliente entram por ciclo (o resto do orçamento é das ofertas normais). */
const LIST_PER_CYCLE = 2;

async function processClient(client: Client, ctx: Ctx): Promise<ClientResult> {
  const base = { clientId: client.id, name: client.name, published: 0, candidates: 0 };
  if (client.sendingPaused) return { ...base, note: 'envios pausados' };
  if (!withinHours(client.sendHourFrom, client.sendHourTo)) return base; // fora do horário: nada a gerar
  const targets = await activeNumberIds(client.id);
  if (!targets.length) return { ...base, note: 'nenhum chip online com grupo ligado' };

  const account = await getAccountByClient(client.id);
  if (!account || account.status === 'pending') return { ...base, note: 'conta do Mercado Livre não conectada' };
  let session: MlSession | null = null;
  const getSession = async () => (session ??= await sessionFor(account, ctx));

  if (client.couponsEnabled && !ctx.dryRun) await prepareCoupons(client, account, getSession, ctx.log);

  const budget = offerBudget(client, await countQueued(client.id));
  if (!budget) return base;

  // 1) lista do ML do cliente (entra mesmo sem desconto)
  let fromList: Candidate[] = [];
  let listNote: string | undefined;
  if (client.mlListName.trim()) {
    try {
      const { list, products } = await fetchListProducts(await getSession(), client.mlListName);
      for (const p of products) await upsertProduct(p, listTag(client.id));
      await recordListSync(client.id, products.length, null);
      fromList = await listCandidates(client, Math.min(LIST_PER_CYCLE, budget));
      ctx.log.info(`${client.name}: lista "${list.name}" com ${products.length} produtos; ${fromList.length} entram neste ciclo`);
    } catch (e) {
      if (e instanceof SessionExpiredError) throw e;
      listNote = `lista do ML: ${errMsg(e)}`;
      await recordListSync(client.id, null, errMsg(e));
      ctx.log.warn(`${client.name}: ${listNote}`);
    }
  }

  // 2) ofertas normais (filtros do cliente) completam o orçamento
  const ranked = await rankCandidates(client, client.filters);
  // sem duplicata no mesmo ciclo: mesmo produto, anúncio ou título (a lista e a vitrine podem trazer o mesmo item com códigos diferentes)
  const seen = new Set<string>();
  const ids = (p: Candidate) => [`k:${p.productKey}`, `i:${p.itemId}`, `t:${p.title.trim().toLowerCase()}`];
  const picked = [...fromList, ...ranked]
    .filter((p) => {
      if (ids(p).some((x) => seen.has(x))) return false;
      ids(p).forEach((x) => seen.add(x));
      return true;
    })
    .slice(0, budget);
  const candidates = ranked.length + fromList.length;
  if (!picked.length) return { ...base, candidates, note: listNote };

  const s = await getSession();
  const tag = account.affiliateTag ?? s.tags[0];
  if (!tag) return { ...base, candidates, note: 'etiqueta de afiliado não encontrada' };

  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] ${client.name}: ${picked.length} de ${candidates} → ${picked.map((p) => `${p.score} ${p.title.slice(0, 40)}`).join(' | ')}`);
    return { ...base, candidates, note: listNote };
  }

  const links = await new AffiliateLinkGenerator(s, account.id, tag).generate(picked.map((p) => p.url));
  let published = 0;
  for (const [i, p] of picked.entries()) {
    const link = links[i];
    if (!link.ok) {
      ctx.log.warn(`${client.name}: sem link para ${p.productKey}: ${link.error}`);
      continue;
    }
    const offerId = await insertOffer({
      clientId: client.id,
      productKey: p.productKey,
      price: p.price,
      previousPrice: p.previousPrice,
      discountPct: p.discountPct,
      commissionPct: p.commissionPct,
      score: p.score,
      affiliateUrl: link.shortUrl,
      source: p.source,
      cycleId: ctx.cycleId,
    });
    for (const n of targets) await publishToNumber(n, { offerId });
    published++;
  }
  ctx.log.info(`${client.name}: ${published} ofertas publicadas (${fromList.length} da lista, ${ranked.length} candidatas, orçamento ${budget}, ${targets.length} chip(s))`);
  return { ...base, published, candidates, note: listNote };
}

const PRODUCTS_PER_CODE = 3;

/**
 * Atualiza os códigos do Promobit e traz da vitrine ofertas frescas das categorias dos cupons
 * (para os itens de cada cupom). O link do cupom no Promobit leva ao perfil de afiliado DELES
 * no ML, sem os produtos — não seguimos.
 */
async function refreshCouponCodes(session: MlSession, otherSessions: () => AsyncGenerator<MlSession>, log: Logger) {
  try {
    const codes = await session.withPage((page) => fetchPromobitCoupons(page));
    await upsertCouponCodes(codes);
    // valida no ML (a maioria esgota em minutos e continua listada no Promobit)
    let pending = await codesToCheck();
    const checks: Awaited<ReturnType<typeof checkCodes>> = [];
    const runOn = async (s: MlSession) => {
      const done = await checkCodes(s, pending);
      for (const c of done) await saveCodeCheck(c.code, c.status, c.message, c.campaignId);
      checks.push(...done);
      pending = pending.filter((code) => !done.some((d) => d.code === code));
    };
    await runOn(session);
    if (pending.length) for await (const s of otherSessions()) {
      await runOn(s);
      if (!pending.length) break;
    }
    const valid = checks.filter((c) => c.status === 'valid').map((c) => c.code);
    const cats = [...new Set(codes.flatMap((c) => couponCategories(c)))].slice(0, 5);
    if (cats.length) await discover(session, cats.map((id) => ({ tag: categoryTag(id), query: { filters: [{ id: 'category' as const, value: id }] } })), log);
    log.info(`cupons: ${codes.length} no Promobit; ${checks.length} testados no ML (${pending.length} ficaram para o próximo ciclo), ${valid.length} válidos (${valid.join(', ') || '—'})`);
  } catch (e) {
    if (e instanceof SessionExpiredError) throw e;
    log.warn(`falha ao atualizar cupons: ${errMsg(e)}`);
  }
}

/**
 * Reserva os códigos deste cliente (cada código vai para UM cliente por 24 h, divididos por igual,
 * preferindo os do tema dele) e prepara os itens de cada um (até 3 ofertas da categoria do cupom)
 * com o link de afiliado DO CLIENTE.
 */
async function prepareCoupons(client: Client, account: MlAccount, getSession: () => Promise<MlSession>, log: Logger) {
  try {
    const claimed = await claimCodesForClient(client.id, preferTheme(client));
    const todo = await withoutProducts(client.id, claimed.map((c) => c.code));
    let withItems = 0;
    for (const c of claimed.filter((x) => todo.has(x.code))) {
      // 1) produtos reais do cupom (busca da campanha no ML); 2) reserva: ofertas da categoria do tema
      let picks: { title: string; price: number | null; url: string }[] = [];
      if (c.campaignId) picks = await fetchListingProducts(await getSession(), couponListingUrl(c.campaignId), PRODUCTS_PER_CODE).catch(() => []);
      if (!picks.length) {
        const cats = couponCategories(c);
        if (cats.length)
          picks = (await rankCandidates(client, { ...client.filters, categories: cats, keywords: [], includeFeatured: false, onlyBestSellers: false, maxPrice: null })).slice(0, PRODUCTS_PER_CODE);
      }
      let products: { title: string; price: number | null; shortUrl: string }[] = [];
      if (picks.length) {
        const session = await getSession();
        const tag = account.affiliateTag ?? session.tags[0];
        if (!tag) return;
        const links = await new AffiliateLinkGenerator(session, account.id, tag).generate(picks.map((p) => p.url));
        products = picks.flatMap((p, i) => {
          const l = links[i];
          return l?.ok ? [{ title: p.title, price: p.price, shortUrl: l.shortUrl }] : [];
        });
      }
      await saveCouponProducts(client.id, c.code, products);
      if (products.length) withItems++;
    }
    log.info(`${client.name}: ${claimed.length} cupom(ns) reservados (${claimed.map((c) => c.code).join(', ') || '—'}); ${todo.size} preparados agora, ${withItems} com itens`);
  } catch (e) {
    if (e instanceof SessionExpiredError) throw e;
    log.warn(`${client.name}: falha ao preparar cupons: ${errMsg(e)}`);
  }
}

const preferTheme = (client: Client) => {
  const tops = new Set(client.filters.categories.map(topCategoryOf));
  return (c: { code: string; title: string; discountOn: string | null }) => couponCategories(c).some((x) => tops.has(x));
};

async function claimCouponsFairly(clients: Client[], log: Logger) {
  const want = clients.filter((c) => c.couponsEnabled && !c.sendingPaused);
  want.sort((a, b) => Number(b.filters.categories.length > 0) - Number(a.filters.categories.length > 0));
  for (const c of want) await claimCodesForClient(c.id, preferTheme(c)).catch((e) => log.warn(`${c.name}: falha ao reservar cupons: ${errMsg(e)}`));
}

/** Sessão da conta do cliente (reaproveita se já estiver aberta neste ciclo). */
async function sessionFor(account: MlAccount, ctx: Ctx): Promise<MlSession> {
  const open = ctx.opened.get(account.id);
  if (open) return open;
  try {
    const s = await ctx.browser.open(account.id);
    ctx.opened.set(account.id, s);
    await markAccountOk(account.id, s.tags[0] ?? null);
    return s;
  } catch (e) {
    if (e instanceof SessionExpiredError) await markAccountExpired(account.id, e.message);
    throw e;
  }
}

async function openFirstWorking(browser: MlBrowser, accounts: MlAccount[], log: Logger) {
  for (const account of accounts) {
    try {
      const session = await browser.open(account.id);
      await markAccountOk(account.id, session.tags[0] ?? null);
      return { account, session };
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) throw e;
      log.warn(`conta #${account.id} (cliente ${account.clientId}) com sessão expirada`);
      await markAccountExpired(account.id, e.message);
    }
  }
  return null;
}
