/**
 * Servidor web: painel (admin + clientes), assets e login remoto do Mercado Livre (HTTP + WebSocket).
 * Fica atrás do nginx (HTTPS) em 127.0.0.1:8080.
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { migrate, sql } from '../db/client.js';
import { getAccount } from '../db/repos/ml-accounts.js';
import { getClient } from '../db/repos/clients.js';
import { config } from '../shared/config.js';
import { createLogger } from '../shared/log.js';
import { homeFor, purgeExpiredSessions, SESSION_COOKIE, userFromSession } from './auth.js';
import { flashCookie, HttpError, parseCookies, readBody, readFlash, redirect, Router, sameOrigin, SECURITY_HEADERS, sendHtml, type Ctx } from './http.js';
import { verifyLoginToken } from './login-token.js';
import { RemoteBrowser, viewportFromQuery, type ClientMsg, type ServerMsg } from './remote-browser.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerClientRoutes } from './routes/client.js';
import { html } from './html.js';
import { documentShell } from './views/ui.js';
import { mlConnectPage } from './views/ml-connect.js';

const log = createLogger('web');
config.loginLinkSecret(); // falha cedo se não estiver configurado
await migrate();

// ---- assets estáticos (carregados na memória) ----------------------------------
const ASSETS: Record<string, { type: string; body: Buffer }> = {};
for (const [name, type] of [
  ['app.css', 'text/css; charset=utf-8'],
  ['app.js', 'text/javascript; charset=utf-8'],
  ['ml-connect.js', 'text/javascript; charset=utf-8'],
] as const) {
  ASSETS[name] = { type, body: await readFile(new URL(`./assets/${name}`, import.meta.url)) };
}

// ---- rotas -------------------------------------------------------------------
const router = new Router();
registerAuthRoutes(router);
registerAdminRoutes(router);
registerClientRoutes(router);
router.get('/', (ctx) => redirect(ctx, ctx.user ? homeFor(ctx.user) : '/login'));
router.get('/painel', (ctx) => redirect(ctx, '/')); // endereço do painel antigo
router.get('/conectar-ml', async (ctx) => {
  const tok = verifyLoginToken(ctx.url.searchParams.get('t'));
  if (!tok || !loginSessions.usable(tok.nonce)) {
    return sendHtml(ctx, mlConnectPage({ error: 'Link inválido, expirado ou já utilizado. Gere um novo no painel (Conexões → Conectar conta).' }), 410);
  }
  const account = await getAccount(tok.accountId);
  const client = account ? await getClient(account.clientId) : null;
  sendHtml(ctx, mlConnectPage({ clientName: client?.name }));
});

function clientIp(req: IncomingMessage) {
  return (req.headers['x-real-ip'] as string | undefined) ?? req.socket.remoteAddress ?? '?';
}

function errorPage(ctx: Ctx, status: number, msg: string) {
  sendHtml(
    ctx,
    documentShell(
      'Erro',
      html`<div class="auth"><div class="auth-card"><div class="brand"><span class="brand-mark">🔥</span><span>Bot de Ofertas</span></div>
        <h1>${status === 404 ? 'Página não encontrada' : status === 403 ? 'Sem permissão' : 'Algo deu errado'}</h1>
        <p class="muted">${msg}</p><a class="btn primary" href="/">Voltar ao painel</a></div></div>`,
    ),
    status,
  );
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');

  if (url.pathname === '/health') return void res.writeHead(200, SECURITY_HEADERS).end('ok');
  if (url.pathname.startsWith('/assets/')) {
    const a = ASSETS[url.pathname.slice(8)];
    if (!a) return void res.writeHead(404, SECURITY_HEADERS).end('not found');
    return void res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': a.type, 'Cache-Control': 'public, max-age=31536000, immutable' }).end(a.body);
  }

  const cookies = parseCookies(req.headers.cookie);
  let bodyCache: Promise<URLSearchParams> | null = null;
  const ctx: Ctx = {
    req,
    res,
    url,
    params: {},
    user: await userFromSession(cookies[SESSION_COOKIE]),
    flash: readFlash(cookies),
    ip: clientIp(req),
    form: () => (bodyCache ??= readBody(req).then((b) => new URLSearchParams(b))),
  };
  // a mensagem flash vale para uma página só
  if (ctx.flash && req.method === 'GET') res.setHeader('Set-Cookie', flashCookie(null));

  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) throw new HttpError(403, 'Origem inválida.');
    const m = router.match(req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET'), url.pathname);
    if (!m) throw new HttpError(404, 'Esta página não existe.');
    ctx.params = m.params;
    await m.handler(ctx);
  } catch (e) {
    if (res.headersSent) return void res.end();
    if (e instanceof HttpError) {
      if (e.status === 401) return redirect(ctx, `/login`);
      return errorPage(ctx, e.status, e.message);
    }
    log.error(`${req.method} ${url.pathname}`, e);
    errorPage(ctx, 500, 'Erro inesperado. Tente de novo em instantes.');
  }
}

const server = createServer((req, res) => void handle(req, res));

// ---- login remoto do ML (WebSocket) ------------------------------------------------
/**
 * Uma sessão de navegador por vez (RAM do container). Um link novo da mesma conta substitui a sessão
 * anterior. Tokens usados ficam marcados até expirarem (uso único).
 */
const IDLE_CLOSE_MS = 2 * 60_000; // página fechada: libera o navegador (RAM) e o "login em andamento"
const loginSessions = {
  active: null as { nonce: string; rb: RemoteBrowser; clients: number; idleTimer?: NodeJS.Timeout } | null,
  used: new Map<string, number>(),
  usable(nonce: string) {
    return !this.used.has(nonce) || this.active?.nonce === nonce;
  },
};

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
wss.on('connection', async (ws: WebSocket, req) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const tok = verifyLoginToken(url.searchParams.get('t'));
  const send = (m: ServerMsg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  if (!tok || !loginSessions.usable(tok.nonce)) {
    send({ t: 'closed', v: 'Link inválido, expirado ou já utilizado.' });
    return ws.close();
  }
  const s = loginSessions;
  if (s.active && s.active.nonce !== tok.nonce) {
    // Link mais novo da MESMA conta substitui o anterior (página esquecida aberta, outro aparelho…).
    // De OUTRA conta: só toma a vaga se ninguém estiver usando a sessão atual (página já fechada).
    const sameAccount = s.active.rb.accountId === tok.accountId;
    if (!sameAccount && s.active.clients > 0) {
      send({ t: 'closed', v: 'Outra conta está sendo conectada agora. Tente de novo em alguns minutos.' });
      return ws.close();
    }
    log.info(`login ML: sessão anterior (conta #${s.active.rb.accountId}) substituída por um link novo`);
    await s.active.rb.close(sameAccount ? 'Este link foi substituído por um mais novo.' : 'Sessão encerrada.');
    s.active = null;
  }
  // mesma aba trocando de modo (computador ↔ celular): reabre o navegador no modo pedido
  const wantMobile = viewportFromQuery(url.searchParams).mobile;
  if (s.active && s.active.nonce === tok.nonce && s.active.rb.mobile !== wantMobile) {
    log.info(`login ML: trocando para o modo ${wantMobile ? 'celular' : 'computador'} (conta #${tok.accountId})`);
    await s.active.rb.close('Trocando de modo…');
    s.active = null;
  }
  s.used.set(tok.nonce, tok.exp);
  log.info(`login ML: cliente conectado (conta #${tok.accountId}, ${s.active ? 'reconexão' : 'nova sessão'})`);

  let rb: RemoteBrowser;
  if (s.active) {
    rb = s.active.rb; // reconexão (ex.: recarregou a página)
  } else {
    rb = new RemoteBrowser(tok.accountId, () => {
      if (s.active?.rb === rb) s.active = null;
    });
    s.active = { nonce: tok.nonce, rb, clients: 0 };
    send({ t: 'info', v: 'Abrindo o Mercado Livre…' });
    try {
      await rb.start(viewportFromQuery(url.searchParams));
    } catch (e) {
      log.error('falha ao iniciar navegador', e);
      await rb.close('Erro ao abrir o navegador remoto.');
      return ws.close();
    }
  }
  const session = s.active;
  if (session) {
    session.clients++;
    clearTimeout(session.idleTimer);
    ws.on('close', () => {
      session.clients--;
      if (session.clients > 0 || rb.closed) return;
      session.idleTimer = setTimeout(() => void rb.close('Página fechada.'), IDLE_CLOSE_MS);
    });
  }
  rb.attachClient(send);
  send({ t: 'info', v: 'Faça o login normalmente. Ao terminar, toque em "Salvar sessão".' });

  ws.on('message', async (raw) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    await rb.handle(msg).catch((e) => log.error('erro ao processar entrada', e));
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [n, exp] of loginSessions.used) if (exp < now) loginSessions.used.delete(n);
}, 60_000).unref();
setInterval(() => void purgeExpiredSessions().catch(() => {}), 6 * 3600_000).unref();

server.listen(config.port, () => log.info(`ouvindo na porta ${config.port} (${config.publicUrl})`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await loginSessions.active?.rb.close('Servidor reiniciando.');
    server.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
