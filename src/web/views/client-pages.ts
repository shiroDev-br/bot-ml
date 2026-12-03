/** Páginas do painel do cliente (também usadas pelo admin ao abrir um cliente). */
import type { Client } from '../../db/repos/clients.js';
import type { MlAccount } from '../../db/repos/ml-accounts.js';
import type { OfferListItem } from '../../db/repos/offers.js';
import type { User } from '../../db/repos/users.js';
import { canPost, isSenderAlive, type SendLogItem, type WaGroup, type WaNumber } from '../../db/repos/whatsapp.js';
import { CATEGORY_TREE, categoryName } from '../../mercadolivre/categories.js';
import { formatCaption } from '../../offers/format.js';
import type { Candidate } from '../../pipeline/select.js';
import { attr, html, type Html } from '../html.js';
import { ago, badge, brl, card, dateTime, empty, hourMin, icon, pageHead, postButton, stat } from './ui.js';

// ---- rótulos -----------------------------------------------------------------------

export const ML_STATUS: Record<string, [string, 'ok' | 'warn' | 'err' | '']> = {
  active: ['Conectada', 'ok'],
  expired: ['Sessão expirada', 'err'],
  pending: ['Não conectada', 'warn'],
};

export function chipState(n: WaNumber): [string, 'ok' | 'warn' | 'err' | 'info' | ''] {
  if (!isSenderAlive(n)) return ['Serviço de envio fora do ar', 'err'];
  switch (n.state) {
    case 'open':
      return ['Conectado', 'ok'];
    case 'pairing':
      return ['Aguardando pareamento', 'info'];
    case 'connecting':
      return ['Conectando…', 'warn'];
    case 'logged_out':
      return ['Desconectado', 'err'];
    default:
      return ['Não conectado', 'warn'];
  }
}

export function sourceLabel(src: string): string {
  const [kind, val] = [src.slice(0, src.indexOf(':')), src.slice(src.indexOf(':') + 1)];
  if (kind === 'cat') return categoryName(val);
  if (kind === 'q') return `busca: ${val}`;
  if (kind === 'list') return 'da sua lista do ML';
  if (src === 'manual') return 'enviada pelo painel';
  if (val === 'extra_commission') return 'comissão extra';
  if (val === 'best_seller') return 'mais vendidos';
  // ofertas do MVP (antes das tags)
  if (src.startsWith('category:')) return categoryName(src.slice(9));
  if (src.startsWith('extra_commission')) return 'comissão extra';
  if (src.startsWith('best_seller')) return 'mais vendidos';
  return src;
}

// ---- visão geral -----------------------------------------------------------------

export type DashboardData = {
  client: Client;
  user: User;
  account: MlAccount | null;
  numbers: WaNumber[];
  groups: WaGroup[];
  upcoming: OfferListItem[];
  recent: SendLogItem[];
  stats: { sentToday: number; queued: number };
};

export function dashboardPage(d: DashboardData, tabsHtml: Html | ''): Html {
  const { client, account, numbers, groups } = d;
  const base = `/c/${client.id}`;
  const online = numbers.filter((n) => n.state === 'open' && isSenderAlive(n));
  const groupsOn = groups.filter((g) => g.enabled && canPost(g));
  const nextSend = numbers
    .map((n) => n.nextSendAt)
    .filter((x): x is Date => Boolean(x && x.getTime() > Date.now()))
    .sort((a, b) => a.getTime() - b.getTime())[0];

  const alerts: Html[] = [];
  if (!account || account.status !== 'active')
    alerts.push(alertBox('warn', account?.status === 'expired' ? 'A conta do Mercado Livre desconectou' : 'Conecte a conta do Mercado Livre',
      'Sem ela não dá para gerar seus links de afiliado.', html`<a class="btn sm" href="${base}/conexoes">Conectar</a>`));
  if (!online.length)
    alerts.push(alertBox('warn', 'Nenhum WhatsApp conectado', 'Conecte o chip do bot para as ofertas saírem.', html`<a class="btn sm" href="${base}/conexoes">Conectar WhatsApp</a>`));
  else if (!groupsOn.length) alerts.push(alertBox('info', 'Nenhum grupo recebendo ofertas', 'Ligue pelo menos um grupo na lista de grupos.'));
  if (client.sendingPaused) alerts.push(alertBox('warn', 'Envios pausados', 'Nenhuma oferta será enviada até você retomar.'));
  if (!client.active) alerts.push(alertBox('error', 'Cliente desativado', 'O administrador desativou este painel.'));

  const pauseBtn = client.sendingPaused
    ? postButton(`${base}/pausa`, 'Retomar envios', { cls: 'primary', ic: 'play', fields: { paused: 0 } })
    : postButton(`${base}/pausa`, 'Pausar envios', { ic: 'pause', fields: { paused: 1 } });

  return html`
    ${pageHead(client.name, statusLine(client), pauseBtn)}
    ${tabsHtml}
    ${alerts}
    <div class="stats">
      ${stat('Enviadas hoje', d.stats.sentToday, 'send', 'ok')}
      ${stat('Na fila', d.stats.queued, 'queue')}
      ${stat('Grupos recebendo', groupsOn.length, 'chat', groupsOn.length ? 'ok' : 'warn')}
      ${stat('Próximo envio', nextSend && !client.sendingPaused ? hourMin(nextSend) : '—', 'clock')}
    </div>
    ${card(
          'Enviar produto agora',
          html`<form method="post" action="${base}/enviar-agora" class="send-now" data-busy="Gerando o link e enviando…">
            <input class="input" name="url" type="url" inputmode="url" enterkeyhint="send" autocomplete="off" required placeholder="Cole o link do produto" />
            <button class="btn primary">${icon('send')}Enviar</button>
          </form>
          <p class="hint">Gera o link de afiliado na conta deste cliente e manda na hora para os grupos ligados, sem esperar a fila (ignora ritmo, horário e pausa). Aceita link de produto, de anúncio ou de compartilhamento.</p>`,
          { sub: 'Manda um produto para os seus grupos na hora.' },
        )}
    <div class="grid grid-main">
      ${card(
        'Próximas ofertas',
        d.upcoming.length
          ? html`<div class="offers">${d.upcoming.map((o, i) => offerRow(o, { order: i + 1, skipAction: `${base}/ofertas/${o.id}/pular` }))}
              ${d.stats.queued > d.upcoming.length ? html`<p class="subtle">+ ${d.stats.queued - d.upcoming.length} na fila depois destas.</p>` : ''}</div>`
          : empty('A fila está vazia. Novas ofertas entram a cada ~30 min, conforme seus filtros.', 'queue'),
        { sub: 'Saem nesta ordem, uma de cada vez, no ritmo configurado. Pule as que não quiser.', flush: true },
      )}
      <div class="stack">
        ${card('Grupos', groupList(client.id, numbers, groups), {
          sub: 'Ligue os grupos que devem receber ofertas.',
          flush: true,
          actions: html`<a class="btn ghost sm" href="${base}/conexoes">${icon('plug')}Conexões</a>`,
        })}
        ${card(
          'Envios recentes',
          d.recent.length
            ? html`<div class="list">${d.recent.map(
                (s) => html`<div class="list-item">
                  <span class="badge ${s.ok ? 'ok' : 'err'} plain">${s.ok ? icon('check') : icon('x')}</span>
                  <div class="grow"><div class="title">${s.title}</div>
                    <div class="subtle">${dateTime(s.sentAt)} · ${s.groupName ?? 'grupo'}${s.error ? html` · <span class="badge err plain">${s.error}</span>` : ''}</div></div>
                </div>`,
              )}</div>`
            : empty('Nenhum envio ainda.', 'send'),
          { flush: true },
        )}
      </div>
    </div>`;
}

function statusLine(c: Client): string {
  return `Envia das ${c.sendHourFrom}h às ${c.sendHourTo}h · uma oferta a cada ${Math.round(c.delayMinSec / 60)}–${Math.round(c.delayMaxSec / 60)} min · até ${c.dailyLimit} por dia em cada chip`;
}

function alertBox(tone: 'warn' | 'info' | 'error', title: string, text: string, action?: Html): Html {
  return html`<div class="alert ${tone}">${icon(tone === 'info' ? 'info' : 'alert')}<div><b>${title}</b><p>${text}</p></div>${action ? html`<div class="actions">${action}</div>` : ''}</div>`;
}

export function offerRow(o: OfferListItem | Candidate, opts: { order?: number; skipAction?: string } = {}): Html {
  const title = o.title;
  const image = o.imageUrl;
  return html`<article class="offer">
    ${image ? html`<img src="${image}" alt="" loading="lazy" />` : html`<div class="noimg"></div>`}
    <div>
      <a class="t" href="${o.url}" target="_blank" rel="noopener">${title}</a>
      <div class="price">${o.previousPrice ? html`<s>${brl(o.previousPrice)}</s>` : ''}<strong>${brl(o.price)}</strong></div>
      <div class="meta">
        <span class="pill off">${o.discountPct}% OFF</span>
        ${o.commissionPct ? html`<span class="pill brand">comissão ${o.commissionPct}%</span>` : ''}
        ${o.bestSeller ? html`<span class="pill">mais vendido</span>` : ''}
        <span class="subtle">${sourceLabel(o.source)}</span>
      </div>
    </div>
    <div class="actions">
      ${opts.order ? html`<span class="order" title="posição na fila">${opts.order}</span>` : ''}
      ${opts.skipAction ? postButton(opts.skipAction, 'Pular', { cls: 'ghost sm', ic: 'skip' }) : ''}
    </div>
  </article>`;
}

function groupList(clientId: number, numbers: WaNumber[], groups: WaGroup[]): Html {
  if (!numbers.some((n) => n.state === 'open')) return empty('Conecte um WhatsApp para ver os grupos.', 'chat');
  if (!groups.length) return empty('O número não está em nenhum grupo. Adicione-o a um grupo e clique em “Atualizar grupos” em Conexões.', 'chat');
  const multi = numbers.length > 1;
  return html`<div class="list">${groups.map((g) => {
    const left = g.leftAt !== null;
    const blocked = !left && !canPost(g);
    const chip = numbers.find((n) => n.id === g.numberId);
    const note = left ? 'o bot saiu deste grupo' : blocked ? 'só admins enviam: torne o bot admin' : `${g.participants ?? '—'} participantes${g.isAdmin ? ' · bot é admin' : ''}`;
    return html`<div class="list-item" data-row>
      <div class="grow"><div class="title">${g.subject}</div>
        <div class="subtle">${blocked || left ? html`<span class="badge warn plain">${note}</span>` : note}${multi && chip ? ` · ${chip.label}` : ''}</div></div>
      <form method="post" action="/c/${clientId}/grupos" data-auto class="inline">
        <input type="hidden" name="numberId" value="${g.numberId}" /><input type="hidden" name="jid" value="${g.jid}" />
        <label class="switch" title="${g.enabled ? 'Recebendo ofertas' : 'Desligado'}">
          <input type="checkbox" name="enabled" value="1" ${attr('checked', g.enabled)} ${attr('disabled', left)} /><span></span>
        </label>
        <noscript><button class="btn sm">Salvar</button></noscript>
      </form>
    </div>`;
  })}</div>`;
}

// ---- filtros ----------------------------------------------------------------------

export type CouponStats = { available: number; fresh: number; today: number; lastAt: Date | null };

export function filtersPage(opts: { client: Client; tabsHtml: Html | ''; matching: number; sample: Candidate | null; canEdit: boolean; coupons: CouponStats }): Html {
  const { client } = opts;
  const f = client.filters;
  const selected = new Set(f.categories);
  const base = `/c/${client.id}`;
  const sampleCaption = opts.sample
    ? formatCaption(opts.sample, 'https://meli.la/xxxxxx', '')
    : formatCaption({ title: 'Fone Bluetooth com cancelamento de ruído', price: 129.9, previousPrice: 199.9, discountPct: 35, bestSeller: true, rating: 4.7, soldLabel: '+10mil vendidos' }, 'https://meli.la/xxxxxx', '');

  return html`
    ${pageHead('Ofertas e filtros', 'Escolha o que entra no seu grupo. As mudanças valem a partir do próximo ciclo (~30 min).')}
    ${opts.tabsHtml}
    <div class="alert info">${icon('info')}<div><b>${opts.matching} produtos do catálogo de agora passam nos filtros salvos.</b>
      <p>O catálogo é atualizado a cada ciclo. Se o número ficar baixo, afrouxe os filtros.</p></div></div>
    <form class="stack" method="post" action="${base}/filtros">
      ${card(
        'Sua lista do Mercado Livre',
        html`<div class="form">
          <div class="field"><label for="mll">Nome da lista</label>
            <input class="input" id="mll" name="mlListName" maxlength="100" value="${client.mlListName}" placeholder="Ex.: Lista Nazaré Ranch" />
            <span class="hint">Os produtos dessa lista (Favoritos → suas listas, na conta do Mercado Livre) entram na fila <b>mesmo sem desconto</b>, até 2 por ciclo, sem repetir antes do prazo de repetição. Deixe vazio para não usar.</span></div>
          ${listStatus(client)}
        </div>`,
        { sub: 'Produtos escolhidos a dedo, misturados às ofertas automáticas.' },
      )}
      ${card(
        'Cupons de desconto',
        html`<div class="form">
          <label class="check"><input type="checkbox" name="couponsEnabled" ${attr('checked', client.couponsEnabled)} />
            <span><b>Enviar cupons de desconto com código no grupo</b><br />
            <span class="hint">Uma mensagem com até 10 cupons do Mercado Livre (código para digitar no carrinho) e até 3 produtos de cada um, com o seu link de afiliado. Só manda códigos que o grupo ainda não recebeu nas últimas 12 h; respeita o horário de envio e a pausa.</span></span></label>
          <div class="field"><label for="ci">Frequência</label>
            <select class="input" id="ci" name="couponIntervalMin">
              ${[30, 60, 120, 180, 360].map((m) => html`<option value="${m}" ${attr('selected', client.couponIntervalMin === m)}>${m < 60 ? `a cada ${m} min` : m === 60 ? 'a cada 1 hora' : `a cada ${m / 60} horas`}</option>`)}
            </select></div>
          ${client.couponsEnabled
            ? html`<p class="subtle">${badge(`${opts.coupons.fresh} códigos novos para enviar`, opts.coupons.fresh ? 'ok' : 'warn')}
                ${opts.coupons.available} ativos agora · ${opts.coupons.today} enviado(s) hoje${opts.coupons.lastAt ? html` · última mensagem ${ago(opts.coupons.lastAt)}` : ''}
                ${!opts.coupons.available ? ' · a lista de códigos é atualizada no próximo ciclo do coletor (~30 min)' : ''}</p>`
            : ''}
        </div>`,
        { sub: 'Cupons com código (fonte: Promobit), além das ofertas.' },
      )}
      ${card(
        'Categorias em destaque',
        html`<div class="chips prio">
            ${CATEGORY_TREE.map(
              (top) => html`<label class="pill-check"><input type="checkbox" name="priorityCategories" value="${top.id}" ${attr('checked', f.priorityCategories.includes(top.id))} /><span>${top.name}</span></label>`,
            )}
          </div>
          <p class="hint">Essas categorias são buscadas em todo ciclo e ganham prioridade na fila, sem deixar de mandar as outras. Use para garantir mais ofertas do que o seu público mais compra (ex.: TVs e eletrodomésticos), mesmo quando a comissão é menor.</p>`,
        { sub: 'Mais ofertas destas categorias, sem excluir as demais.' },
      )}
      ${card(
        'Categorias',
        html`<div class="cat-tools">
            <input class="input" type="search" placeholder="Buscar categoria…" data-cat-search />
            <button type="button" class="btn ghost sm" data-cat-clear>Limpar</button>
            <span class="subtle" data-cat-total></span>
          </div>
          <div class="cats" data-cats>
            ${CATEGORY_TREE.map(
              (top) => html`<details class="cat" ${attr('open', top.children.some((c) => selected.has(c.id)))}>
                <summary>
                  <input type="checkbox" name="categories" value="${top.id}" ${attr('checked', selected.has(top.id))} aria-label="${top.name} (todas)" />
                  <span>${top.name}</span><span class="count"></span><span class="chev">${icon('chevron')}</span>
                </summary>
                <div class="subs">${top.children.map(
                  (c) => html`<label><input type="checkbox" name="categories" value="${c.id}" ${attr('checked', selected.has(c.id))} />${c.name}</label>`,
                )}</div>
              </details>`,
            )}
          </div>`,
        { sub: 'Marque a categoria inteira ou só as subcategorias que interessam. Nenhuma marcada = todas.' },
      )}
      <div class="grid grid-2">
        ${card(
          'Palavras-chave',
          html`<div class="form">
            <div class="field"><label for="kw">Buscar também por</label>
              <textarea class="input" id="kw" name="keywords" placeholder="air fryer&#10;whey protein&#10;fone bluetooth">${f.keywords.join('\n')}</textarea>
              <span class="hint">Uma por linha (até 15). O coletor pesquisa esses termos na vitrine de afiliados.</span></div>
            <div class="field"><label for="ex">Nunca enviar produtos com</label>
              <textarea class="input" id="ex" name="excludeWords" placeholder="usado&#10;recondicionado">${f.excludeWords.join('\n')}</textarea>
              <span class="hint">Uma por linha. Compara com o título, sem diferenciar acentos/maiúsculas.</span></div>
            <label class="check"><input type="checkbox" name="includeFeatured" ${attr('checked', f.includeFeatured)} />
              <span><b>Incluir destaques gerais</b><br /><span class="hint">Com categorias/palavras escolhidas, também recebe "comissão extra" e "mais vendidos" de qualquer categoria.</span></span></label>
          </div>`,
        )}
        ${card(
          'Preço, desconto e comissão',
          html`<div class="form">
            <div class="row">
              <div class="field"><label for="md">Desconto mínimo</label>
                <div class="input-group"><input class="input" id="md" name="minDiscountPct" type="number" min="0" max="95" value="${f.minDiscountPct}" /><span>%</span></div></div>
              <div class="field"><label for="mc">Comissão mínima</label>
                <div class="input-group"><input class="input" id="mc" name="minCommissionPct" type="number" min="0" max="50" step="0.5" value="${f.minCommissionPct}" /><span>%</span></div></div>
            </div>
            <div class="row">
              <div class="field"><label for="pmin">Preço mínimo</label>
                <div class="input-group"><span>R$</span><input class="input" id="pmin" name="minPrice" type="number" min="0" step="1" value="${f.minPrice}" /></div></div>
              <div class="field"><label for="pmax">Preço máximo</label>
                <div class="input-group"><span>R$</span><input class="input" id="pmax" name="maxPrice" type="number" min="0" step="1" value="${f.maxPrice ?? ''}" placeholder="sem limite" /></div></div>
            </div>
            <label class="check"><input type="checkbox" name="onlyBestSellers" ${attr('checked', f.onlyBestSellers)} />
              <span><b>Só "mais vendidos"</b><br /><span class="hint">Produtos com o selo de mais vendido do Mercado Livre.</span></span></label>
          </div>`,
        )}
      </div>
      ${card(
        'Mensagem',
        html`<div class="grid grid-2">
          <div class="field"><label for="ft">Rodapé (opcional)</label>
            <textarea class="input" id="ft" name="captionFooter" maxlength="500" data-footer-input placeholder="📢 Entre no nosso grupo: https://chat.whatsapp.com/...">${client.captionFooter}</textarea>
            <span class="hint">Vai no fim de toda oferta. Use *negrito* e _itálico_ do WhatsApp.</span></div>
          <div class="wa-preview"><div class="wa-bubble">
            ${opts.sample?.imageUrl ? html`<img src="${opts.sample.imageUrl}" alt="" />` : ''}
            <div class="txt">${sampleCaption}<span data-footer-preview>${client.captionFooter.trim() ? `\n\n${client.captionFooter.trim()}` : ''}</span></div>
          </div></div>
        </div>`,
        { sub: 'Prévia de como a oferta aparece no grupo.' },
      )}
      ${opts.canEdit ? html`<div class="form-foot"><button class="btn primary">${icon('check')}Salvar filtros</button></div>` : ''}
    </form>`;
}

function listStatus(c: Client): Html | '' {
  if (!c.mlListName.trim()) return '';
  if (c.mlListError) return html`<div class="alert error">${icon('alert')}<div><b>Não deu para ler a lista</b><p>${c.mlListError}</p></div></div>`;
  if (!c.mlListSyncedAt) return html`<p class="subtle">A lista será lida no próximo ciclo do coletor (~30 min).</p>`;
  return html`<p class="subtle">${badge(`${c.mlListItems ?? 0} produtos disponíveis`, 'ok')} lida ${ago(c.mlListSyncedAt)}</p>`;
}

// ---- conexões ----------------------------------------------------------------------

export function connectionsPage(opts: { client: Client; user: User; tabsHtml: Html | ''; account: MlAccount | null; numbers: WaNumber[] }): Html {
  const { client, account, numbers, user } = opts;
  const base = `/c/${client.id}`;
  const [mlLabel, mlTone] = ML_STATUS[account?.status ?? 'pending'];
  const isAdmin = user.role === 'admin';

  const mlCard = card(
    'Mercado Livre',
    html`<div class="conn">
        <div class="conn-icon ml">${icon('store')}</div>
        <div>
          <div class="actions">${badge(mlLabel, mlTone)}${account?.affiliateTag ? html`<span class="pill">etiqueta: ${account.affiliateTag}</span>` : ''}</div>
          <p class="subtle">${account?.lastOkAt ? `Último uso com sucesso ${ago(account.lastOkAt)}` : 'Conta de afiliado usada para gerar os seus links (a comissão é sua).'}
            ${account?.status === 'expired' && account.lastError ? html` · ${account.lastError}` : ''}</p>
        </div>
        ${postButton(`${base}/ml/conectar`, account?.status === 'active' ? 'Reconectar' : 'Conectar conta', { cls: account?.status === 'active' ? '' : 'primary', ic: 'external' })}
      </div>
      <ol class="steps">
        <li>Abre uma página com o site do Mercado Livre rodando no nosso servidor.</li>
        <li>Entre com e-mail/telefone e senha (não use “Entrar com Google”) e confirme o código.</li>
        <li>Quando aparecer sua conta logada, toque em <b>Salvar sessão</b>. Sua senha não fica salva.</li>
      </ol>`,
    { sub: 'Programa de Afiliados do Mercado Livre' },
  );

  const chips = numbers.map((n) => chipCard(client.id, n, isAdmin));

  return html`
    ${pageHead('Conexões', 'Conta de afiliado e números de WhatsApp que enviam as ofertas.')}
    ${opts.tabsHtml}
    <div class="stack">
      ${mlCard}
      ${chips.length ? chips : card('WhatsApp', empty('Nenhum chip cadastrado.', 'chat'))}
      ${isAdmin
        ? html`<form method="post" action="${base}/chips" class="card"><div class="card-body actions">
            <input class="input" name="label" placeholder="Nome do chip (ex.: Chip 2)" maxlength="40" />
            <button class="btn">${icon('plus')}Adicionar chip</button>
            <span class="subtle">Vários chips dividem os grupos e reduzem o risco de ban.</span></div></form>`
        : ''}
    </div>`;
}

function chipCard(clientId: number, n: WaNumber, isAdmin: boolean): Html {
  const base = `/c/${clientId}/chips/${n.id}`;
  const [label, tone] = chipState(n);
  const open = n.state === 'open';
  const actions = html`<div class="actions">
    ${open ? postButton(`${base}/grupos`, 'Atualizar grupos', { cls: 'sm', ic: 'refresh' }) : ''}
    ${open ? postButton(`${base}/desconectar`, 'Desconectar', { cls: 'sm danger', confirm: 'Desconectar este número? Vai precisar escanear o QR code de novo.' }) : ''}
    ${isAdmin ? postButton(`${base}/remover`, '', { cls: 'sm ghost', ic: 'trash', confirm: 'Remover este chip do cliente? Ele será desconectado.' }) : ''}
  </div>`;

  const pairing = open
    ? ''
    : html`<div class="pairing" data-pairing="${base}/status">
        <div class="stack">
          <div><b>Conectar o número</b>
            <ol class="steps">
              <li>No celular do chip, abra o WhatsApp → <b>Aparelhos conectados</b> → <b>Conectar aparelho</b>.</li>
              <li>Clique em <b>Gerar QR code</b> e escaneie (vale 3 minutos).</li>
            </ol></div>
          <div class="actions">${postButton(`${base}/parear`, 'Gerar QR code', { cls: 'primary', ic: 'refresh' })}</div>
          <form method="post" action="${base}/parear" class="field">
            <label for="ph${n.id}">Está no mesmo celular? Conecte com código:</label>
            <div class="actions"><input class="input" id="ph${n.id}" name="phone" inputmode="tel" placeholder="(11) 99999-9999" required />
              <button class="btn">Gerar código</button></div>
            <span class="hint">No WhatsApp: Aparelhos conectados → Conectar aparelho → <b>Conectar com número de telefone</b>.</span>
          </form>
          <p class="subtle"><span data-state>${label}</span> <span data-error class="badge err plain hidden"></span></p>
        </div>
        <div class="qr-box" data-qr>Clique em “Gerar QR code”</div>
      </div>`;

  return card(
    html`<span class="actions"><span class="conn-icon wa">${icon('chat')}</span>${n.label || `Chip ${n.id}`}</span>`,
    html`<div class="actions">${badge(label, tone)}${n.phone ? html`<span class="pill">+${n.phone}</span>` : ''}
        ${n.lastError && !open ? html`<span class="subtle">${n.lastError}</span>` : ''}</div>
      ${pairing}`,
    { actions },
  );
}
