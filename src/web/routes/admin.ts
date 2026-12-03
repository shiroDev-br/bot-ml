/** Painel master: visão geral, clientes e coletor. */
import { catalogStats } from '../../db/repos/catalog.js';
import { createClient, listClientsOverview } from '../../db/repos/clients.js';
import { listCycles } from '../../db/repos/cycles.js';
import { listCycleOffers, offerStatsToday } from '../../db/repos/offers.js';
import { createUser, emailTaken } from '../../db/repos/users.js';
import { sendStatsToday } from '../../db/repos/whatsapp.js';
import { DEFAULT_FILTERS } from '../../offers/filters.js';
import { generatePassword, hashPassword, requireAdmin } from '../auth.js';
import { redirect, sendHtml, type Ctx, type Router } from '../http.js';
import { clientsPage, collectorPage, credentialsPage, newClientPage, overviewPage, type AdminAlert } from '../views/admin-pages.js';
import { appShell } from '../views/ui.js';
import type { Html } from '../html.js';
import { adminNav } from './nav.js';

function page(ctx: Ctx, active: Parameters<typeof adminNav>[0], title: string, content: Html) {
  sendHtml(ctx, appShell({ title, user: ctx.user!, nav: adminNav(active), flash: ctx.flash, content }));
}

export function registerAdminRoutes(r: Router) {
  r.get('/admin', async (ctx) => {
    requireAdmin(ctx);
    const [clients, cycles, sends, offers, catalog] = await Promise.all([
      listClientsOverview(),
      listCycles(20),
      sendStatsToday(),
      offerStatsToday(),
      catalogStats(),
    ]);
    const alerts: AdminAlert[] = [];
    for (const c of clients.filter((c) => c.active)) {
      if (c.mlStatus === 'expired') alerts.push({ tone: 'error', text: `${c.name}: sessão do Mercado Livre expirou.`, href: `/c/${c.id}/conexoes` });
      if (c.numbers > c.numbersOnline) alerts.push({ tone: 'warn', text: `${c.name}: ${c.numbers - c.numbersOnline} chip(s) offline.`, href: `/c/${c.id}/conexoes` });
    }
    const last = cycles[0];
    if (last && last.status !== 'ok' && last.status !== 'running') alerts.push({ tone: 'error', text: `Último ciclo do coletor: ${last.error ?? last.status}`, href: '/admin/coletor' });
    if (last && Date.now() - last.startedAt.getTime() > 2 * 3600_000) alerts.push({ tone: 'warn', text: 'O coletor não roda há mais de 2 horas (fora do horário ou parado).' });

    page(
      ctx,
      'overview',
      'Visão geral',
      overviewPage({
        clients,
        cycles,
        alerts,
        totals: {
          sentToday: sends.sent,
          queued: offers.queued,
          numbers: clients.reduce((s, c) => s + c.numbers, 0),
          online: clients.reduce((s, c) => s + c.numbersOnline, 0),
          fresh: catalog.fresh,
        },
      }),
    );
  });

  r.get('/admin/clientes', async (ctx) => {
    requireAdmin(ctx);
    page(ctx, 'clients', 'Clientes', clientsPage(await listClientsOverview()));
  });

  r.get('/admin/clientes/novo', (ctx) => {
    requireAdmin(ctx);
    page(ctx, 'clients', 'Novo cliente', newClientPage());
  });

  r.post('/admin/clientes', async (ctx) => {
    requireAdmin(ctx);
    const f = await ctx.form();
    const name = (f.get('name') ?? '').trim().slice(0, 80);
    const email = (f.get('email') ?? '').trim().toLowerCase();
    if (!name) return redirect(ctx, '/admin/clientes/novo', { type: 'error', msg: 'Informe o nome do cliente.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return redirect(ctx, '/admin/clientes/novo', { type: 'error', msg: 'E-mail inválido.' });
    if (await emailTaken(email)) return redirect(ctx, '/admin/clientes/novo', { type: 'error', msg: 'Já existe um usuário com esse e-mail.' });

    const clientId = await createClient(name, DEFAULT_FILTERS);
    const password = generatePassword();
    await createUser({ email, name: (f.get('userName') ?? '').trim().slice(0, 80), role: 'client', clientId, passwordHash: await hashPassword(password) });
    page(ctx, 'clients', 'Cliente criado', credentialsPage({ title: `Cliente "${name}" criado`, email, password, next: `/c/${clientId}`, nextLabel: 'Abrir painel do cliente' }));
  });

  r.get('/admin/coletor', async (ctx) => {
    requireAdmin(ctx);
    const cycles = await listCycles(40);
    const param = ctx.url.searchParams.get('ciclo');
    const selected = (param && cycles.find((c) => c.id === Number(param))) || cycles[0] || null;
    const offers = selected ? await listCycleOffers(selected.id) : [];
    page(ctx, 'collector', 'Coletor', collectorPage(cycles, selected, offers));
  });
}
