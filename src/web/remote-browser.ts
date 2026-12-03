import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { markAccountOk, markSessionSaved } from '../db/repos/ml-accounts.js';
import { verifySessionFile } from '../mercadolivre/session.js';
import { BROWSER_PROFILE, browserLaunchOptions, config, isHeaded, userAgentFor } from '../shared/config.js';
import { createLogger } from '../shared/log.js';

const logger = createLogger('ml-login');
const LINKBUILDER = 'https://www.mercadolivre.com.br/afiliados/linkbuilder';

export type ClientMsg =
  | { t: 'down' | 'up' | 'move'; x: number; y: number }
  | { t: 'tap'; x: number; y: number }
  | { t: 'wheel'; dy: number }
  | { t: 'text'; v: string }
  | { t: 'key'; k: string }
  | { t: 'back' }
  | { t: 'save' };

export type ServerMsg =
  | { t: 'frame'; d: string }
  | { t: 'viewport'; w: number; h: number }
  | { t: 'kbd'; on: boolean }
  | { t: 'info'; v: string }
  | { t: 'saved' }
  | { t: 'error'; v: string }
  | { t: 'closed'; v: string };

const ALLOWED_KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const MAX_SESSION_MS = 30 * 60_000;

/** Tamanho da "janela" remota. No celular é estreita (o site do ML se adapta e fica legível). */
export type RemoteViewport = { width: number; height: number; mobile: boolean };

export function viewportFromQuery(q: URLSearchParams): RemoteViewport {
  if (q.get('m') !== '1') return { ...BROWSER_PROFILE.viewport, mobile: false };
  const n = (v: string | null, min: number, max: number, def: number) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.round(Math.min(max, Math.max(min, x))) : def;
  };
  return { width: n(q.get('w'), 360, 500, 400), height: n(q.get('h'), 520, 1000, 760), mobile: true };
}

/**
 * Navegador rodando na VPS (Xvfb), transmitido para o cliente via screencast (CDP).
 * O cliente envia cliques/teclas; nada de senha passa pelo nosso código além do que o
 * próprio usuário digita na página do Mercado Livre.
 */
export class RemoteBrowser {
  private browser!: Browser;
  private context!: BrowserContext;
  private page!: Page;
  private cdp?: CDPSession;
  private userAgent = '';
  private timer?: NodeJS.Timeout;
  private send: (m: ServerMsg) => void = () => {};
  private vp: RemoteViewport = { ...BROWSER_PROFILE.viewport, mobile: false };
  closed = false;

  get mobile() {
    return this.vp.mobile;
  }

  constructor(
    readonly accountId: number,
    private onClose: () => void,
  ) {}

  attachClient(send: (m: ServerMsg) => void) {
    this.send = send;
    send({ t: 'viewport', w: this.vp.width, h: this.vp.height });
    // o screencast só emite quadros quando a tela muda: manda um quadro inicial (útil em reconexão)
    this.page
      ?.screenshot({ type: 'jpeg', quality: 60 })
      .then((buf) => this.send({ t: 'frame', d: buf.toString('base64') }))
      .catch(() => {});
  }

  async start(vp: RemoteViewport) {
    const headed = isHeaded();
    this.vp = vp;
    this.browser = await chromium.launch(browserLaunchOptions());
    // Com janela real (Xvfb) o UA nativo já é de Chrome normal; só sobrescreve no modo headless.
    // No celular o navegador remoto se apresenta como celular: a página de login do ML no modo
    // desktop tem largura mínima de 920px e fica ilegível numa tela pequena. Ao salvar, a sessão
    // é testada num contexto de DESKTOP (como o coletor usa) antes de ser aceita.
    this.context = await this.browser.newContext({
      ...BROWSER_PROFILE,
      viewport: { width: vp.width, height: vp.height },
      ...(vp.mobile
        ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: mobileUserAgentFor(this.browser.version()) }
        : headed
          ? {}
          : { userAgent: userAgentFor(this.browser.version()) }),
    });
    this.context.on('page', (p) => void this.focus(p)); // popups / novas abas
    this.page = await this.context.newPage();
    await this.focus(this.page);
    this.userAgent = await this.page.evaluate(() => navigator.userAgent);
    await this.page.goto(config.mlLoginUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    log(`navegador remoto aberto (${headed ? 'com janela/Xvfb' : 'headless'}, ${vp.width}x${vp.height}${vp.mobile ? ' celular' : ''})`);
    this.timer = setTimeout(() => void this.close('Tempo esgotado. Gere um novo link.'), MAX_SESSION_MS);
  }

  private async focus(p: Page) {
    if (this.cdp) await this.cdp.detach().catch(() => {});
    this.page = p;
    p.on('framenavigated', (f) => {
      if (f === p.mainFrame()) log(`navegou para ${safeUrl(f.url())}`);
    });
    p.on('close', () => {
      const other = this.context.pages().find((x) => !x.isClosed());
      if (other && !this.closed) void this.focus(other);
    });
    const cdp = await this.context.newCDPSession(p);
    this.cdp = cdp;
    // Janela no Xvfb não tem foco do sistema: emula foco para os campos receberem teclas.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await p.bringToFront().catch(() => {});
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      this.send({ t: 'frame', d: data });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 60,
      maxWidth: this.vp.width * (this.vp.mobile ? 2 : 1),
      maxHeight: this.vp.height * (this.vp.mobile ? 2 : 1),
    });
  }

  async handle(msg: ClientMsg) {
    if (this.closed) return;
    const { page } = this;
    const { width, height } = this.vp;
    switch (msg.t) {
      case 'tap': {
        // toque no celular: clique + avisa se caiu num campo de texto (para abrir o teclado)
        const [x, y] = [clamp(msg.x, 0, width), clamp(msg.y, 0, height)];
        if (this.vp.mobile) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await page.waitForTimeout(150);
        this.send({ t: 'kbd', on: await this.focusedIsEditable() });
        break;
      }
      case 'move':
      case 'down':
      case 'up': {
        const x = clamp(msg.x, 0, width);
        const y = clamp(msg.y, 0, height);
        await page.mouse.move(x, y);
        if (msg.t === 'down') await page.mouse.down();
        if (msg.t === 'up') await page.mouse.up();
        break;
      }
      case 'wheel':
        await page.mouse.wheel(0, clamp(msg.dy, -2000, 2000));
        break;
      case 'text':
        if (typeof msg.v !== 'string' || msg.v.length > 500) break;
        // Teclas reais (keydown/keypress/keyup), como uma pessoa digitando; colagens longas vão direto.
        if (msg.v.length <= 3) await page.keyboard.type(msg.v);
        else await page.keyboard.insertText(msg.v);
        break;
      case 'key':
        if (ALLOWED_KEYS.has(msg.k)) await page.keyboard.press(msg.k);
        break;
      case 'back':
        await page.goBack().catch(() => {});
        break;
      case 'save':
        await this.save();
        break;
    }
  }

  private async focusedIsEditable(): Promise<boolean> {
    return this.page
      .evaluate(() => {
        let el = document.activeElement as HTMLElement | null;
        while (el instanceof HTMLIFrameElement) el = (el.contentDocument?.activeElement as HTMLElement | null) ?? null;
        if (!el) return false;
        const editable =
          el.isContentEditable ||
          el.tagName === 'TEXTAREA' ||
          (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes((el as HTMLInputElement).type));
        // no celular o teclado cobre a metade de baixo: traz o campo para perto do topo
        if (editable) window.scrollBy(0, el.getBoundingClientRect().top - 90);
        return editable;
      })
      .catch(() => false);
  }

  private async save() {
    const url = this.page.url();
    log(`tentativa de salvar em ${safeUrl(url)}`);
    let host = '';
    try {
      host = new URL(url).host;
    } catch {}
    const onMl = /(^|\.)mercadoli(vre|bre)\.com(\.br)?$/.test(host);
    if (!onMl || /\/login|lgz|registration|identification|signin/i.test(url)) {
      this.send({ t: 'error', v: 'O login ainda não foi concluído. Termine de entrar na conta (até aparecer a página do Mercado Livre logada) e tente de novo.' });
      return;
    }
    const state = await this.context.storageState();
    const mlCookies = state.cookies.filter((c) => /mercadoli(vre|bre)\.com/.test(c.domain));
    if (mlCookies.length === 0) {
      this.send({ t: 'error', v: 'Nenhum cookie do Mercado Livre encontrado. Faça o login primeiro.' });
      return;
    }
    const file = config.mlSessionFile(this.accountId);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const candidate = `${file}.new`;
    await writeFile(candidate, JSON.stringify(state), { mode: 0o600 });

    // Antes de aceitar: a sessão precisa funcionar num navegador de DESKTOP (é assim que o coletor a usa).
    this.send({ t: 'info', v: 'Conferindo se a sessão funciona no servidor…' });
    const check = await verifySessionFile(this.browser, candidate);
    if (!check.ok) {
      await unlink(candidate).catch(() => {});
      log(`sessão da conta #${this.accountId} recusada na verificação (${check.where})`);
      this.send({
        t: 'error',
        v: this.vp.mobile
          ? 'O Mercado Livre não aceitou esta sessão fora do celular. Faça a conexão por um computador, por favor.'
          : 'O Mercado Livre não aceitou esta sessão. Confira se terminou o login e tente de novo.',
      });
      return;
    }
    await rename(candidate, file);
    await chmod(file, 0o600);
    const meta = { savedAt: new Date().toISOString(), userAgent: this.userAgent, browserVersion: this.browser.version(), lastUrl: safeUrl(url), viaMobile: this.vp.mobile };
    await writeFile(`${file.replace(/\.json$/, '')}.meta.json`, JSON.stringify(meta, null, 2), { mode: 0o600 });
    await markSessionSaved(this.accountId);
    await markAccountOk(this.accountId, check.tags[0] ?? null);
    log(`sessão da conta #${this.accountId} salva e verificada (${mlCookies.length} cookies; etiqueta ${check.tags[0] ?? 'não encontrada'})`);
    this.send({ t: 'saved' });
    await this.close('Sessão salva com sucesso. Pode fechar esta página.');
  }

  async close(reason: string) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    log(`sessão encerrada: ${reason}`);
    this.send({ t: 'closed', v: reason });
    await this.browser?.close().catch(() => {});
    this.onClose();
  }
}

function log(msg: string) {
  logger.info(msg);
}

/** Só host + path: nunca loga query string (pode conter tokens). */
function safeUrl(u: string) {
  try {
    const x = new URL(u);
    return x.host + x.pathname;
  } catch {
    return '(url inválida)';
  }
}

/** Chrome de celular com a mesma versão do Chromium em uso. */
function mobileUserAgentFor(browserVersion: string): string {
  const major = browserVersion.split('.')[0];
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`;
}

function clamp(n: number, min: number, max: number) {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}
