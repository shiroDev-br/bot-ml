/** Rotas do painel de um cliente: /c/:id/... (cliente acessa o próprio; admin acessa todos). */
import QRCode from 'qrcode';
import { getClient, setSendingPaused, updateCouponSettings, updateFilters, updateSettings, type Client } from '../../db/repos/clients.js';
import { couponStats } from '../../db/repos/coupons.js';
import { getAccountByClient } from '../../db/repos/ml-accounts.js';
import { countQueued, listUpcoming, skipOffer } from '../../db/repos/offers.js';
import { createUser, emailTaken, listClientUsers, setDisabled, setPassword } from '../../db/repos/users.js';
import {
  createNumber, getNumber, isSenderAlive, listClientGroups, listNumbers, recentSends, sendStatsToday, setGroupEnabled, softDeleteNumber,
} from '../../db/repos/whatsapp.js';
import { parseFilters } from '../../offers/filters.js';
import { rankCandidates } from '../../pipeline/select.js';
import { ManualSendError, sendProductNow } from '../../offers/manual.js';
import { createLogger } from '../../shared/log.js';
import { sendWaCommand } from '../../whatsapp/control.js';
import { generatePassword, hashPassword, requireAdmin, requireClientAccess } from '../auth.js';
import { HttpError, idParam, redirect, sendHtml, sendJson, type Ctx, type Router } from '../http.js';
import { loginLinkFor } from '../login-token.js';
import { credentialsPage, sendingPage, usersPage } from '../views/admin-pages.js';
import { chipState, connectionsPage, dashboardPage, filtersPage } from '../views/client-pages.js';
import { appShell, tabs } from '../views/ui.js';
import { clientTabs, sidebarFor, type ClientSection } from './nav.js';
import type { Html } from '../html.js';

const log = createLogger('web:client');

/** Carrega o cliente da rota checando o acesso. */
async function loadClient(ctx: Ctx): Promise<Client> {
  const id = idParam(ctx, 'id');
  requireClientAccess(ctx, id);
  const client = await getClient(id);
  if (!client) throw new HttpError(404, 'Cliente não encontrado');
  return client;
}

function page(ctx: Ctx, client: Client, section: ClientSection, title: string, content: (tabsHtml: Html | '') => Html) {
  const user = ctx.user!;
  const tabsHtml = user.role === 'admin' ? tabs(clientTabs(user, client.id, section)) : '';
  sendHtml(ctx, appShell({ title, user, nav: sidebarFor(user, client.id, section), flash: ctx.flash, content: content(tabsHtml) }));
}

const wantsJson = (ctx: Ctx) => (ctx.req.headers.accept ?? '').includes('application/json');
const num = (v: string | null, def: number) => (v === null || v.trim() === '' || !Number.isFinite(Number(v)) ? def : Number(v));
const lines = (v: string | null) => (v ?? '').split(/[\n,;]/).map((s) => s.trim()).filter(Boolean);

export function registerClientRoutes(r: Router) {
  // ---- visão geral ----
  r.get('/c/:id', async (ctx) => {
    const client = await loadClient(ctx);
    const [account, numbers, groups, upcoming, recent, sends, queued] = await Promise.all([
      getAccountByClient(client.id),
      listNumbers(client.id),
      listClientGroups(client.id),
      listUpcoming(client.id, 10),
      recentSends(client.id, 15),
      sendStatsToday(client.id),
      countQueued(client.id),
    ]);
    page(ctx, client, 'home', client.name, (t) =>
      dashboardPage({ client, user: ctx.user!, account, numbers, groups, upcoming, recent, stats: { sentToday: sends.sent, queued } }, t),
    );
  });

  r.post('/c/:id/pausa', async (ctx) => {
    const client = await loadClient(ctx);
    const paused = (await ctx.form()).get('paused') === '1';
    await setSendingPaused(client.id, paused);
    redirect(ctx, `/c/${client.id}`, { type: 'ok', msg: paused ? 'Envios pausados.' : 'Envios retomados.' });
  });

  // admin ou o próprio dono do cliente (loadClient confere o acesso)
  r.post('/c/:id/enviar-agora', async (ctx) => {
    const client = await loadClient(ctx);
    const url = ((await ctx.form()).get('url') ?? '').trim().slice(0, 2000);
    try {
      const r = await sendProductNow(client.id, url);
      redirect(ctx, `/c/${client.id}`, { type: 'ok', msg: `Enviando agora: ${r.title.slice(0, 80)} (${r.shortUrl}).` });
    } catch (e) {
      if (!(e instanceof ManualSendError)) log.error(`envio manual (cliente ${client.id})`, e);
      redirect(ctx, `/c/${client.id}`, { type: 'error', msg: e instanceof ManualSendError ? e.message : 'Falha inesperada ao enviar. Tente de novo.' });
    }
  });

  r.post('/c/:id/ofertas/:oid/pular', async (ctx) => {
    const client = await loadClient(ctx);
    const ok = await skipOffer(client.id, idParam(ctx, 'oid'));
    redirect(ctx, `/c/${client.id}`, ok ? { type: 'ok', msg: 'Oferta pulada.' } : { type: 'info', msg: 'Essa oferta já saiu da fila.' });
  });

  r.post('/c/:id/grupos', async (ctx) => {
    const client = await loadClient(ctx);
    const form = await ctx.form();
    const enabled = form.get('enabled') === '1';
    const ok = await setGroupEnabled(client.id, num(form.get('numberId'), 0), form.get('jid') ?? '', enabled);
    if (wantsJson(ctx)) return sendJson(ctx, { ok }, ok ? 200 : 404);
    redirect(ctx, `/c/${client.id}`, ok ? { type: 'ok', msg: enabled ? 'Grupo ligado.' : 'Grupo desligado.' } : { type: 'error', msg: 'Grupo não encontrado.' });
  });

  // ---- filtros ----
  r.get('/c/:id/filtros', async (ctx) => {
    const client = await loadClient(ctx);
    const [ranked, coupons] = await Promise.all([rankCandidates(client, client.filters), couponStats(client.id)]);
    page(ctx, client, 'filters', 'Ofertas e filtros', (t) =>
      filtersPage({ client, tabsHtml: t, matching: ranked.length, sample: ranked[0] ?? null, canEdit: true, coupons }),
    );
  });

  r.post('/c/:id/filtros', async (ctx) => {
    const client = await loadClient(ctx);
    const form = await ctx.form();
    const filters = parseFilters({
      categories: form.getAll('categories'),
      keywords: lines(form.get('keywords')),
      excludeWords: lines(form.get('excludeWords')),
      minDiscountPct: form.get('minDiscountPct'),
      minPrice: form.get('minPrice'),
      maxPrice: form.get('maxPrice'),
      minCommissionPct: form.get('minCommissionPct'),
      onlyBestSellers: form.get('onlyBestSellers'),
      includeFeatured: form.get('includeFeatured'),
      priorityCategories: form.getAll('priorityCategories'),
    });
    await updateFilters(client.id, filters, (form.get('captionFooter') ?? '').slice(0, 500), (form.get('mlListName') ?? '').trim().slice(0, 100));
    const interval = [30, 60, 120, 180, 360].includes(num(form.get('couponIntervalMin'), 60)) ? num(form.get('couponIntervalMin'), 60) : 60;
    await updateCouponSettings(client.id, form.get('couponsEnabled') === 'on', interval);
    redirect(ctx, `/c/${client.id}/filtros`, { type: 'ok', msg: 'Filtros salvos. Valem a partir do próximo ciclo.' });
  });

  // ---- conexões ----
  r.get('/c/:id/conexoes', async (ctx) => {
    const client = await loadClient(ctx);
    const [account, numbers] = await Promise.all([getAccountByClient(client.id), listNumbers(client.id)]);
    page(ctx, client, 'connections', 'Conexões', (t) => connectionsPage({ client, user: ctx.user!, tabsHtml: t, account, numbers }));
  });

  r.post('/c/:id/ml/conectar', async (ctx) => {
    const client = await loadClient(ctx);
    const account = await getAccountByClient(client.id);
    if (!account) throw new HttpError(404, 'Conta não encontrada');
    redirect(ctx, loginLinkFor(account.id));
  });

  r.post('/c/:id/chips', async (ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    const label = ((await ctx.form()).get('label') ?? '').trim().slice(0, 40);
    const count = (await listNumbers(client.id)).length;
    await createNumber(client.id, label || `Chip ${count + 1}`);
    await sendWaCommand({ cmd: 'reconcile' });
    redirect(ctx, `/c/${client.id}/conexoes`, { type: 'ok', msg: 'Chip adicionado. Conecte-o pelo QR code.' });
  });

  /** Chip da rota, garantindo que pertence ao cliente. */
  const loadChip = async (ctx: Ctx) => {
    const client = await loadClient(ctx);
    const chip = await getNumber(idParam(ctx, 'nid'));
    if (!chip || chip.clientId !== client.id || chip.deletedAt) throw new HttpError(404, 'Chip não encontrado');
    return { client, chip };
  };

  r.get('/c/:id/chips/:nid/status', async (ctx) => {
    const { chip } = await loadChip(ctx);
    const [label] = chipState(chip);
    const pairing = chip.state === 'pairing' && chip.pairingUntil && chip.pairingUntil.getTime() > Date.now();
    sendJson(ctx, {
      state: chip.state,
      alive: isSenderAlive(chip),
      label,
      lastError: chip.lastError,
      pairingCode: pairing ? chip.pairingCode : null,
      qrSvg: pairing && chip.qr ? await QRCode.toString(chip.qr, { type: 'svg', margin: 1, width: 232 }) : null,
    });
  });

  r.post('/c/:id/chips/:nid/parear', async (ctx) => {
    const { client, chip } = await loadChip(ctx);
    let phone = ((await ctx.form()).get('phone') ?? '').replace(/\D/g, '');
    if (phone && (phone.length === 10 || phone.length === 11)) phone = '55' + phone; // número BR sem DDI
    if (phone && phone.length < 12) return redirect(ctx, `/c/${client.id}/conexoes`, { type: 'error', msg: 'Número inválido. Use DDD + número.' });
    await sendWaCommand({ cmd: 'pair', numberId: chip.id, phone: phone || null });
    redirect(ctx, `/c/${client.id}/conexoes`, { type: 'info', msg: phone ? 'Gerando o código… ele aparece em alguns segundos.' : 'Gerando o QR code… ele aparece em alguns segundos.' });
  });

  r.post('/c/:id/chips/:nid/desconectar', async (ctx) => {
    const { client, chip } = await loadChip(ctx);
    await sendWaCommand({ cmd: 'logout', numberId: chip.id });
    redirect(ctx, `/c/${client.id}/conexoes`, { type: 'ok', msg: 'Desconectando o número…' });
  });

  r.post('/c/:id/chips/:nid/grupos', async (ctx) => {
    const { client, chip } = await loadChip(ctx);
    await sendWaCommand({ cmd: 'sync_groups', numberId: chip.id });
    redirect(ctx, `/c/${client.id}`, { type: 'info', msg: 'Atualizando a lista de grupos… recarregue em alguns segundos.' });
  });

  r.post('/c/:id/chips/:nid/remover', async (ctx) => {
    requireAdmin(ctx);
    const { client, chip } = await loadChip(ctx);
    await softDeleteNumber(client.id, chip.id);
    await sendWaCommand({ cmd: 'reconcile' });
    redirect(ctx, `/c/${client.id}/conexoes`, { type: 'ok', msg: 'Chip removido.' });
  });

  // ---- ritmo de envio (admin) ----
  r.get('/c/:id/envio', async (ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    page(ctx, client, 'sending', 'Ritmo de envio', (t) => sendingPage(client, t));
  });

  r.post('/c/:id/envio', async (ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    const f = await ctx.form();
    const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));
    const from = clamp(num(f.get('sendHourFrom'), client.sendHourFrom), 0, 23);
    const to = clamp(num(f.get('sendHourTo'), client.sendHourTo), from + 1, 24);
    const dMin = clamp(num(f.get('delayMinMin'), client.delayMinSec / 60) * 60, 30, 4 * 3600);
    const dMax = clamp(num(f.get('delayMaxMin'), client.delayMaxSec / 60) * 60, dMin, 4 * 3600);
    await updateSettings(client.id, {
      name: (f.get('name') ?? '').trim().slice(0, 80) || client.name,
      active: f.get('active') === 'on',
      sendingPaused: f.get('sendingPaused') === 'on',
      sendHourFrom: from,
      sendHourTo: to,
      delayMinSec: dMin,
      delayMaxSec: dMax,
      dailyLimit: clamp(num(f.get('dailyLimit'), client.dailyLimit), 0, 2000),
      maxOfferAgeMin: clamp(num(f.get('maxOfferAgeH'), client.maxOfferAgeMin / 60) * 60, 30, 360),
      repostCooldownDays: clamp(num(f.get('repostCooldownDays'), client.repostCooldownDays), 0, 60),
      noSameDayRepeat: f.get('noSameDayRepeat') === 'on',
    });
    redirect(ctx, `/c/${client.id}/envio`, { type: 'ok', msg: 'Configuração de envio salva.' });
  });

  // ---- usuários (admin) ----
  r.get('/c/:id/usuarios', async (ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    const users = await listClientUsers(client.id);
    page(ctx, client, 'users', 'Usuários', (t) => usersPage(client.id, users, t));
  });

  r.post('/c/:id/usuarios', async (ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    const f = await ctx.form();
    const email = (f.get('email') ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return redirect(ctx, `/c/${client.id}/usuarios`, { type: 'error', msg: 'E-mail inválido.' });
    if (await emailTaken(email)) return redirect(ctx, `/c/${client.id}/usuarios`, { type: 'error', msg: 'Já existe um usuário com esse e-mail.' });
    const password = generatePassword();
    await createUser({ email, name: (f.get('name') ?? '').trim().slice(0, 80), role: 'client', clientId: client.id, passwordHash: await hashPassword(password) });
    page(ctx, client, 'users', 'Acesso criado', () =>
      credentialsPage({ title: 'Acesso criado', email, password, next: `/c/${client.id}/usuarios`, nextLabel: 'Voltar aos usuários' }),
    );
  });

  const loadClientUser = async (ctx: Ctx) => {
    requireAdmin(ctx);
    const client = await loadClient(ctx);
    const uid = idParam(ctx, 'uid');
    const user = (await listClientUsers(client.id)).find((u) => u.id === uid);
    if (!user) throw new HttpError(404, 'Usuário não encontrado');
    return { client, target: user };
  };

  r.post('/c/:id/usuarios/:uid/senha', async (ctx) => {
    const { client, target } = await loadClientUser(ctx);
    const password = generatePassword();
    await setPassword(target.id, await hashPassword(password));
    page(ctx, client, 'users', 'Nova senha', () =>
      credentialsPage({ title: 'Nova senha gerada', email: target.email, password, next: `/c/${client.id}/usuarios`, nextLabel: 'Voltar aos usuários' }),
    );
  });

  for (const [path, disabled] of [['bloquear', true], ['desbloquear', false]] as const) {
    r.post(`/c/:id/usuarios/:uid/${path}`, async (ctx) => {
      const { client, target } = await loadClientUser(ctx);
      await setDisabled(target.id, disabled);
      redirect(ctx, `/c/${client.id}/usuarios`, { type: 'ok', msg: disabled ? 'Acesso bloqueado.' : 'Acesso liberado.' });
    });
  }
}
