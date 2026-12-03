/** Páginas do painel master (admin). */
import type { Client, ClientOverview } from '../../db/repos/clients.js';
import type { Cycle } from '../../db/repos/cycles.js';
import type { OfferListItem } from '../../db/repos/offers.js';
import type { User } from '../../db/repos/users.js';
import { config } from '../../shared/config.js';
import { html, attr, type Html } from '../html.js';
import { offerRow, ML_STATUS } from './client-pages.js';
import { ago, badge, card, dateTime, empty, hourMin, icon, pageHead, postButton, stat } from './ui.js';

const CYCLE_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | 'info']> = {
  ok: ['ok', 'ok'],
  running: ['rodando', 'info'],
  error: ['erro', 'err'],
  session_expired: ['sessão expirada', 'warn'],
};

export type AdminAlert = { tone: 'warn' | 'error'; text: string; href?: string };

export function overviewPage(d: {
  clients: ClientOverview[];
  cycles: Cycle[];
  alerts: AdminAlert[];
  totals: { sentToday: number; queued: number; numbers: number; online: number; fresh: number };
}): Html {
  const active = d.clients.filter((c) => c.active).length;
  return html`
    ${pageHead('Visão geral', 'Todos os clientes, chips e o coletor de ofertas.', html`<a class="btn primary" href="/admin/clientes/novo">${icon('plus')}Novo cliente</a>`)}
    ${d.alerts.map(
      (a) => html`<div class="alert ${a.tone}">${icon('alert')}<div>${a.text}</div>${a.href ? html`<div class="actions"><a class="btn sm" href="${a.href}">Resolver</a></div>` : ''}</div>`,
    )}
    <div class="stats">
      ${stat('Clientes ativos', active, 'users')}
      ${stat('Chips online', `${d.totals.online}/${d.totals.numbers}`, 'chat', d.totals.online < d.totals.numbers ? 'warn' : 'ok')}
      ${stat('Envios hoje', d.totals.sentToday, 'send', 'ok')}
      ${stat('Ofertas na fila', d.totals.queued, 'queue')}
      ${stat('Produtos frescos', d.totals.fresh, 'box')}
    </div>
    <div class="grid grid-main">
      ${card('Clientes', clientsTable(d.clients), { flush: true, actions: html`<a class="btn ghost sm" href="/admin/clientes">Ver todos</a>` })}
      ${card('Últimos ciclos do coletor', cycleList(d.cycles.slice(0, 8), null), {
        flush: true,
        actions: html`<a class="btn ghost sm" href="/admin/coletor">Detalhes</a>`,
      })}
    </div>`;
}

export function clientsPage(clients: ClientOverview[]): Html {
  return html`
    ${pageHead('Clientes', `${clients.length} cliente(s) cadastrados.`, html`<a class="btn primary" href="/admin/clientes/novo">${icon('plus')}Novo cliente</a>`)}
    ${card('Todos os clientes', clientsTable(clients), { flush: true })}`;
}

function clientsTable(clients: ClientOverview[]): Html {
  if (!clients.length) return empty(html`Nenhum cliente ainda. <a href="/admin/clientes/novo">Cadastre o primeiro</a>.`, 'users');
  return html`<div class="table-wrap"><table class="cards">
    <thead><tr><th>Cliente</th><th>Mercado Livre</th><th>Chips</th><th>Grupos</th><th>Hoje</th><th>Fila</th></tr></thead>
    <tbody>${clients.map((c) => {
      const [ml, tone] = ML_STATUS[c.mlStatus ?? 'pending'];
      return html`<tr data-href="/c/${c.id}">
        <td><a href="/c/${c.id}"><b>${c.name}</b></a>${!c.active ? html` ${badge('inativo')}` : c.sendingPaused ? html` ${badge('pausado', 'warn')}` : ''}</td>
        <td data-label="Mercado Livre">${badge(ml, tone)}</td>
        <td data-label="Chips" class="num">${badge(`${c.numbersOnline}/${c.numbers} online`, c.numbers && c.numbersOnline === c.numbers ? 'ok' : 'warn')}</td>
        <td data-label="Grupos ligados" class="num">${c.groupsOn}</td>
        <td data-label="Enviadas hoje" class="num">${c.sentToday}</td>
        <td data-label="Na fila" class="num">${c.queued}</td>
      </tr>`;
    })}</tbody></table></div>`;
}

function cycleList(cycles: Cycle[], selectedId: number | null): Html {
  if (!cycles.length) return empty('Nenhum ciclo ainda.', 'radar');
  return html`<div class="list">${cycles.map((c) => {
    const [label, tone] = CYCLE_STATUS[c.status] ?? [c.status, 'info'];
    const dur = c.finishedAt ? `${Math.round((c.finishedAt.getTime() - c.startedAt.getTime()) / 1000)}s` : '…';
    return html`<a class="list-item ${c.id === selectedId ? 'active' : ''}" href="/admin/coletor?ciclo=${c.id}">
      <div class="grow"><div class="title">${dateTime(c.startedAt)} ${badge(label, tone)}</div>
        <div class="subtle">${c.uniqueProducts ?? '—'} produtos · ${c.candidates ?? '—'} candidatas · <b>${c.published ?? 0} ofertas</b> · ${dur}</div>
        ${c.error ? html`<div class="subtle">${c.error}</div>` : ''}</div>
    </a>`;
  })}</div>`;
}

export function collectorPage(cycles: Cycle[], selected: Cycle | null, offers: OfferListItem[]): Html {
  const head = selected
    ? `Ciclo #${selected.id} · ${dateTime(selected.startedAt)}${selected.finishedAt ? `–${hourMin(selected.finishedAt)}` : ''} · ${selected.queries ?? '—'} consultas · ${selected.fetched ?? '—'} cards`
    : 'Nenhum ciclo';
  const byClient = new Map<string, OfferListItem[]>();
  for (const o of offers) byClient.set(o.clientName ?? '?', [...(byClient.get(o.clientName ?? '?') ?? []), o]);
  return html`
    ${pageHead('Coletor', 'Roda a cada ~30 min: atualiza o catálogo e gera as ofertas de cada cliente.')}
    <div class="grid grid-main">
      ${card(
        head,
        offers.length
          ? html`${[...byClient.entries()].map(([name, list]) => html`<div class="card-head"><h3>${name}</h3><span class="subtle">${list.length} oferta(s)</span></div>
              <div class="offers">${list.map((o) => offerRow(o))}</div>`)}`
          : empty('Nenhuma oferta neste ciclo.', 'box'),
        { flush: true },
      )}
      ${card('Ciclos', cycleList(cycles, selected?.id ?? null), { flush: true })}
    </div>`;
}

export function newClientPage(): Html {
  return html`
    ${pageHead('Novo cliente', 'Cria o painel do cliente com acesso próprio.', undefined, html`<a href="/admin/clientes">Clientes</a> ›`)}
    <div class="grid grid-2">
      ${card(
        'Dados',
        html`<form class="form" method="post" action="/admin/clientes">
          <div class="field"><label for="name">Nome do cliente / grupo</label><input class="input" id="name" name="name" required maxlength="80" placeholder="Ex.: Promoções da Ana" /></div>
          <div class="field"><label for="uname">Nome de quem vai acessar</label><input class="input" id="uname" name="userName" maxlength="80" /></div>
          <div class="field"><label for="email">E-mail de acesso</label><input class="input" id="email" name="email" type="email" required maxlength="200" />
            <span class="hint">Uma senha é gerada e mostrada uma única vez na próxima tela.</span></div>
          <div class="form-foot"><a class="btn ghost" href="/admin/clientes">Cancelar</a><button class="btn primary">Criar cliente</button></div>
        </form>`,
      )}
      ${card(
        'Depois de criar',
        html`<ol class="steps">
          <li>Envie o acesso (e-mail + senha) ao cliente.</li>
          <li>Ele entra no painel e conecta a <b>conta de afiliado do Mercado Livre</b> dele em Conexões.</li>
          <li>Conecta o <b>chip do WhatsApp</b> pelo QR code e liga os grupos.</li>
          <li>Escolhe as categorias e filtros. As ofertas começam a sair no próximo ciclo.</li>
        </ol>`,
      )}
    </div>`;
}

export function credentialsPage(opts: { title: string; email: string; password: string; next: string; nextLabel: string }): Html {
  return html`
    ${pageHead(opts.title)}
    <div class="grid grid-2">
      ${card(
        'Acesso do cliente',
        html`<div class="form">
          <div class="alert warn">${icon('key')}<div><b>Copie agora.</b><p>Por segurança, a senha não é mostrada de novo (dá para gerar outra depois).</p></div></div>
          <div class="field"><span class="label">Endereço</span><span class="secret">${publicLoginUrl()}</span></div>
          <div class="field"><span class="label">E-mail</span><span class="secret">${opts.email}</span></div>
          <div class="field"><span class="label">Senha</span><span class="secret">${opts.password}</span></div>
          <div class="actions">
            <button type="button" class="btn" data-copy="${`Painel: ${publicLoginUrl()}\nE-mail: ${opts.email}\nSenha: ${opts.password}`}">Copiar tudo</button>
            <a class="btn primary" href="${opts.next}">${opts.nextLabel}</a>
          </div>
        </div>`,
      )}
    </div>`;
}

const publicLoginUrl = () => `${config.publicUrl}/login`;

export function sendingPage(client: Client, tabsHtml: Html | ''): Html {
  const c = client;
  return html`
    ${pageHead('Ritmo de envio', 'Controle de volume para proteger os chips contra ban. Só o administrador vê esta página.')}
    ${tabsHtml}
    <form class="grid grid-2" method="post" action="/c/${c.id}/envio">
      ${card(
        'Cliente',
        html`<div class="form">
          <div class="field"><label for="name">Nome</label><input class="input" id="name" name="name" value="${c.name}" required maxlength="80" /></div>
          <label class="check"><input type="checkbox" name="active" ${attr('checked', c.active)} /><span><b>Cliente ativo</b><br /><span class="hint">Desativado: o coletor ignora e nada é enviado.</span></span></label>
          <label class="check"><input type="checkbox" name="sendingPaused" ${attr('checked', c.sendingPaused)} /><span><b>Envios pausados</b><br /><span class="hint">O cliente também pode pausar/retomar pelo painel.</span></span></label>
        </div>`,
      )}
      ${card(
        'Ritmo',
        html`<div class="form">
          <div class="row">
            <div class="field"><label for="hf">Começa às</label><div class="input-group"><input class="input" id="hf" name="sendHourFrom" type="number" min="0" max="23" value="${c.sendHourFrom}" /><span>h</span></div></div>
            <div class="field"><label for="ht">Para às</label><div class="input-group"><input class="input" id="ht" name="sendHourTo" type="number" min="1" max="24" value="${c.sendHourTo}" /><span>h</span></div></div>
          </div>
          <div class="row">
            <div class="field"><label for="dmin">Intervalo mínimo</label><div class="input-group"><input class="input" id="dmin" name="delayMinMin" type="number" min="1" max="240" step="0.5" value="${c.delayMinSec / 60}" /><span>min</span></div></div>
            <div class="field"><label for="dmax">Intervalo máximo</label><div class="input-group"><input class="input" id="dmax" name="delayMaxMin" type="number" min="1" max="240" step="0.5" value="${c.delayMaxSec / 60}" /><span>min</span></div></div>
          </div>
          <div class="row">
            <div class="field"><label for="dl">Limite por dia (por chip)</label><input class="input" id="dl" name="dailyLimit" type="number" min="0" max="2000" value="${c.dailyLimit}" /></div>
            <div class="field"><label for="age">Descartar oferta após</label><div class="input-group"><input class="input" id="age" name="maxOfferAgeH" type="number" min="1" max="6" step="0.5" value="${c.maxOfferAgeMin / 60}" /><span>h</span></div></div>
            <div class="field"><label for="cd">Não repetir produto por</label><div class="input-group"><input class="input" id="cd" name="repostCooldownDays" type="number" min="0" max="60" value="${c.repostCooldownDays}" /><span>dias</span></div></div>
          </div>
          <label class="check"><input type="checkbox" name="noSameDayRepeat" ${attr('checked', c.noSameDayRepeat)} /><span><b>Não repetir o mesmo produto no mesmo dia</b><br /><span class="hint">Nem se o preço cair. Vale também para o mesmo item com outro código ou anúncio de mesmo título.</span></span></label>
          <span class="hint">Chip novo: comece com 10–20 por dia e intervalo de 5–10 min, e aumente aos poucos.</span>
        </div>`,
      )}
      <div class="form-foot"><button class="btn primary">${icon('check')}Salvar</button></div>
    </form>`;
}

export function usersPage(clientId: number, users: User[], tabsHtml: Html | ''): Html {
  const base = `/c/${clientId}/usuarios`;
  return html`
    ${pageHead('Usuários', 'Quem acessa o painel deste cliente.')}
    ${tabsHtml}
    <div class="grid grid-main">
      ${card(
        'Acessos',
        users.length
          ? html`<div class="list">${users.map(
              (u) => html`<div class="list-item">
                <span class="avatar">${(u.name || u.email)[0]?.toUpperCase()}</span>
                <div class="grow"><div class="title">${u.name || u.email} ${u.disabled ? badge('bloqueado', 'err') : ''}</div>
                  <div class="subtle">${u.email} · último acesso ${ago(u.lastLoginAt)}</div></div>
                <div class="actions">
                  ${postButton(`${base}/${u.id}/senha`, 'Nova senha', { cls: 'sm', ic: 'key', confirm: 'Gerar uma nova senha? A atual deixa de funcionar.' })}
                  ${postButton(`${base}/${u.id}/${u.disabled ? 'desbloquear' : 'bloquear'}`, u.disabled ? 'Desbloquear' : 'Bloquear', { cls: `sm ${u.disabled ? '' : 'danger'}` })}
                </div>
              </div>`,
            )}</div>`
          : empty('Nenhum usuário.', 'user'),
        { flush: true },
      )}
      ${card(
        'Novo acesso',
        html`<form class="form" method="post" action="${base}">
          <div class="field"><label for="un">Nome</label><input class="input" id="un" name="name" maxlength="80" /></div>
          <div class="field"><label for="ue">E-mail</label><input class="input" id="ue" name="email" type="email" required maxlength="200" /></div>
          <div class="form-foot"><button class="btn primary">${icon('plus')}Criar acesso</button></div>
        </form>`,
      )}
    </div>`;
}
