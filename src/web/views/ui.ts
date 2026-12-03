/** Layout e componentes do painel. */
import type { User } from '../../db/repos/users.js';
import type { Flash } from '../http.js';
import { html, raw, type Html } from '../html.js';

// ---- ícones (traços no estilo Lucide, desenhados à mão) -----------------------
const ICONS: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 18 6"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l-5-5 5-5M5 12h11"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  alert: '<path d="M12 3 2 21h20z"/><path d="M12 10v4M12 18h0"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h0"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  chat: '<path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.1A8.5 8.5 0 1 1 21 12z"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="8" cy="8" r="1.5"/>',
  box: '<path d="m3 7 9-4 9 4v10l-9 4-9-4z"/><path d="m3 7 9 4 9-4M12 11v10"/>',
  queue: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  skip: '<path d="M5 4v16l10-8zM19 5v14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/>',
  store: '<path d="M4 9 5.5 4h13L20 9M4 9h16v11H4zM4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0"/>',
};
export const icon = (name: keyof typeof ICONS | string) => raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`);

// ---- documento ----------------------------------------------------------------

export function documentShell(title: string, body: Html, opts: { bodyClass?: string } = {}): Html {
  return html`<html lang="pt-BR">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex, nofollow" />
      <title>${title} · Bot de Ofertas</title>
      <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%23ffe600'/%3E%3Ctext x='16' y='22' font-size='17' text-anchor='middle'%3E🔥%3C/text%3E%3C/svg%3E" />
      <link rel="stylesheet" href="/assets/app.css?v=${ASSET_VERSION}" />
    </head>
    <body class="${opts.bodyClass ?? ''}">
      ${body}
      <script src="/assets/app.js?v=${ASSET_VERSION}" defer></script>
    </body>
  </html>`;
}

/** muda a cada deploy (cache-busting dos assets) */
export const ASSET_VERSION = Date.now().toString(36);

export type NavItem = { href: string; label: string; icon: string; active?: boolean };

export function appShell(opts: { title: string; user: User; nav: NavItem[]; flash: Flash | null; content: Html }): Html {
  const { user } = opts;
  const initial = (user.name || user.email).trim()[0]?.toUpperCase() ?? '?';
  return documentShell(
    opts.title,
    html`<div class="app">
      <aside class="sidebar">
        <a class="brand" href="/"><span class="brand-mark">🔥</span><span>Bot de Ofertas</span></a>
        <nav class="nav">
          <div class="nav-label">${user.role === 'admin' ? 'Administração' : 'Seu painel'}</div>
          ${opts.nav.map((n) => html`<a href="${n.href}" class="${n.active ? 'active' : ''}">${icon(n.icon)}<span>${n.label}</span></a>`)}
        </nav>
        <div class="sidebar-foot">
          <a class="avatar" href="/conta" title="Minha conta">${initial}</a>
          <div class="who"><b>${user.name || user.email}</b><span>${user.role === 'admin' ? 'Administrador' : 'Cliente'}</span></div>
          <form method="post" action="/logout" class="inline">
            <button class="btn ghost sm" title="Sair" aria-label="Sair">${icon('logout')}</button>
          </form>
        </div>
      </aside>
      <main class="content">${flashBox(opts.flash)}${opts.content}</main>
    </div>`,
  );
}

export function flashBox(f: Flash | null): Html | '' {
  if (!f) return '';
  const ic = f.type === 'ok' ? 'check' : f.type === 'error' ? 'alert' : 'info';
  return html`<div class="alert ${f.type}" role="status">${icon(ic)}<div>${f.msg}</div></div>`;
}

// ---- componentes ----------------------------------------------------------------

export function pageHead(title: string, subtitle?: string | Html, actions?: Html, crumb?: Html): Html {
  return html`<header class="page-head">
    <div>${crumb ? html`<div class="crumb">${crumb}</div>` : ''}<h1>${title}</h1>${subtitle ? html`<p>${subtitle}</p>` : ''}</div>
    ${actions ? html`<div class="actions">${actions}</div>` : ''}
  </header>`;
}

export function stat(label: string, value: string | number, ic: string, tone: '' | 'ok' | 'warn' | 'err' = ''): Html {
  return html`<div class="stat"><div class="stat-icon ${tone}">${icon(ic)}</div><div><div class="v">${value}</div><div class="k">${label}</div></div></div>`;
}

export function card(title: string | Html, body: Html, opts: { sub?: string; actions?: Html; flush?: boolean; id?: string } = {}): Html {
  return html`<section class="card" ${opts.id ? raw(`id="${opts.id}"`) : ''}>
    <div class="card-head"><div><h2>${title}</h2>${opts.sub ? html`<p>${opts.sub}</p>` : ''}</div>${opts.actions ?? ''}</div>
    <div class="card-body ${opts.flush ? 'flush' : ''}">${body}</div>
  </section>`;
}

export const empty = (msg: string | Html, ic = 'box') => html`<div class="empty">${icon(ic)}<div>${msg}</div></div>`;

export const badge = (text: string, tone: '' | 'ok' | 'warn' | 'err' | 'info' = '') => html`<span class="badge ${tone}">${text}</span>`;

/** Botão que faz POST (com confirmação opcional). */
export function postButton(action: string, label: string | Html, opts: { cls?: string; confirm?: string; fields?: Record<string, string | number>; ic?: string } = {}): Html {
  return html`<form method="post" action="${action}" class="inline" ${opts.confirm ? html`data-confirm="${opts.confirm}"` : ''}>
    ${Object.entries(opts.fields ?? {}).map(([k, v]) => html`<input type="hidden" name="${k}" value="${String(v)}" />`)}
    <button class="btn ${opts.cls ?? ''}">${opts.ic ? icon(opts.ic) : ''}${label}</button>
  </form>`;
}

export function tabs(items: NavItem[]): Html {
  return html`<nav class="tabs">${items.map((t) => html`<a href="${t.href}" class="${t.active ? 'active' : ''}">${icon(t.icon)}${t.label}</a>`)}</nav>`;
}

// ---- formatação ------------------------------------------------------------------

const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const brl = (n: number) => brlFmt.format(n);
const dtFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const hmFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
export const dateTime = (d: Date) => dtFmt.format(d);
export const hourMin = (d: Date) => hmFmt.format(d);

export function ago(d: Date | null): string {
  if (!d) return 'nunca';
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'agora há pouco';
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  return `há ${Math.round(s / 86400)} dias`;
}
