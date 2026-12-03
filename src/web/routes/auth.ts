/** Login, logout e "Minha conta" (troca de senha). */
import { findUserForLogin, getPasswordHash, setPassword, touchLogin } from '../../db/repos/users.js';
import {
  clearLoginFailures, createSession, destroySession, hashPassword, homeFor, loginAllowed, PASSWORD_MIN, recordLoginFailure,
  requireUser, SESSION_COOKIE, sessionCookie, verifyPassword,
} from '../auth.js';
import { html } from '../html.js';
import { flashCookie, parseCookies, redirect, SECURITY_HEADERS, sendHtml, type Ctx, type Router } from '../http.js';
import { adminNav, clientNav } from './nav.js';
import { appShell, card, documentShell, flashBox, pageHead } from '../views/ui.js';

function loginPage(ctx: Ctx, opts: { error?: string; email?: string } = {}) {
  sendHtml(
    ctx,
    documentShell(
      'Entrar',
      html`<div class="auth">
        <form class="auth-card" method="post" action="/login">
          <div class="brand"><span class="brand-mark">🔥</span><span>Bot de Ofertas</span></div>
          <h1>Entrar no painel</h1>
          ${opts.error ? html`<div class="alert error">${opts.error}</div>` : flashBox(ctx.flash)}
          <div class="field"><label for="email">E-mail</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username" required value="${opts.email ?? ''}" autofocus /></div>
          <div class="field"><label for="password">Senha</label>
            <input class="input" id="password" name="password" type="password" autocomplete="current-password" required /></div>
          <button class="btn primary block">Entrar</button>
        </form>
      </div>`,
    ),
    opts.error ? 401 : 200,
  );
}

export function registerAuthRoutes(r: Router) {
  r.get('/login', (ctx) => (ctx.user ? redirect(ctx, homeFor(ctx.user)) : loginPage(ctx)));

  r.post('/login', async (ctx) => {
    const form = await ctx.form();
    const email = (form.get('email') ?? '').trim().slice(0, 200);
    const password = form.get('password') ?? '';
    if (!loginAllowed(ctx.ip, email)) return loginPage(ctx, { email, error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' });
    const user = await findUserForLogin(email);
    const ok = user && !user.disabled && (await verifyPassword(password, user.passwordHash));
    if (!user || !ok) {
      recordLoginFailure(ctx.ip, email);
      return loginPage(ctx, { email, error: 'E-mail ou senha incorretos.' });
    }
    clearLoginFailures(email);
    await touchLogin(user.id);
    const token = await createSession(user.id);
    ctx.res.writeHead(303, { ...SECURITY_HEADERS, Location: homeFor(user), 'Set-Cookie': sessionCookie(token) }).end();
  });

  r.post('/logout', async (ctx) => {
    await destroySession(parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE]);
    ctx.res.writeHead(303, { ...SECURITY_HEADERS, Location: '/login', 'Set-Cookie': sessionCookie(null) }).end();
  });

  r.get('/conta', (ctx) => {
    const user = requireUser(ctx);
    const nav = user.role === 'admin' ? adminNav('') : clientNav(user.clientId!, '');
    sendHtml(
      ctx,
      appShell({
        title: 'Minha conta',
        user,
        nav,
        flash: ctx.flash,
        content: html`${pageHead('Minha conta', user.email)}
          <div class="grid grid-2">
            ${card(
              'Trocar senha',
              html`<form class="form" method="post" action="/conta/senha">
                <div class="field"><label for="cur">Senha atual</label><input class="input" id="cur" name="current" type="password" autocomplete="current-password" required /></div>
                <div class="field"><label for="new">Nova senha</label><input class="input" id="new" name="password" type="password" autocomplete="new-password" minlength="${PASSWORD_MIN}" required />
                  <span class="hint">Pelo menos ${PASSWORD_MIN} caracteres.</span></div>
                <div class="form-foot"><button class="btn primary">Salvar nova senha</button></div>
              </form>`,
            )}
          </div>`,
      }),
    );
  });

  r.post('/conta/senha', async (ctx) => {
    const user = requireUser(ctx);
    const form = await ctx.form();
    const current = form.get('current') ?? '';
    const next = form.get('password') ?? '';
    const hash = await getPasswordHash(user.id);
    if (!hash || !(await verifyPassword(current, hash))) return redirect(ctx, '/conta', { type: 'error', msg: 'Senha atual incorreta.' });
    if (next.length < PASSWORD_MIN) return redirect(ctx, '/conta', { type: 'error', msg: `A nova senha precisa ter pelo menos ${PASSWORD_MIN} caracteres.` });
    await setPassword(user.id, await hashPassword(next)); // derruba as outras sessões
    const token = await createSession(user.id);
    ctx.res.writeHead(303, { ...SECURITY_HEADERS, Location: '/conta', 'Set-Cookie': [sessionCookie(token), flashCookie({ type: 'ok', msg: 'Senha alterada.' })] }).end();
  });
}

