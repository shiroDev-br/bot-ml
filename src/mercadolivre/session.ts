/**
 * Sessões logadas no portal de afiliados.
 *
 * `MlBrowser` abre UM Chromium (Xvfb, mesmas opções do login remoto) e cria um contexto por
 * conta, uma de cada vez — a RAM não cresce com o número de clientes.
 * `MlSession` executa as APIs internas via fetch DENTRO da página do portal (herda cookies e CSRF).
 */
import { existsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { BROWSER_PROFILE, browserLaunchOptions, config, isHeaded, userAgentFor } from '../shared/config.js';
import { sleep } from '../shared/time.js';

export const PORTAL_PAGE = 'https://www.mercadolivre.com.br/afiliados/linkbuilder';
const MIN_INTERVAL_MS = 1500; // entre chamadas (+ até 1 s de jitter): ritmo de uma pessoa usando o portal

export class SessionExpiredError extends Error {
  name = 'SessionExpiredError';
  constructor(msg = 'Sessão do Mercado Livre expirada: reconecte a conta pelo painel.') {
    super(msg);
  }
}

export class MlBrowser {
  private constructor(private browser: Browser) {}

  static async launch(): Promise<MlBrowser> {
    return new MlBrowser(await chromium.launch(browserLaunchOptions()));
  }

  /** Abre a sessão salva da conta. Lança SessionExpiredError se não houver sessão ou ela caiu. */
  async open(accountId: number): Promise<MlSession> {
    const file = config.mlSessionFile(accountId);
    if (!existsSync(file)) throw new SessionExpiredError('Conta do Mercado Livre ainda não conectada.');
    const context = await this.browser.newContext({ ...BROWSER_PROFILE, storageState: file });
    const session = new MlSession(context, await context.newPage(), file);
    try {
      await session.openPortal();
    } catch (e) {
      await context.close().catch(() => {});
      throw e;
    }
    return session;
  }

  async close() {
    await this.browser.close().catch(() => {});
  }
}

export type PostResult<T> = { status: number; data: T | null; text: string };

export class MlSession {
  private csrf = '';
  private lastCall = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** Etiquetas de afiliado da conta, lidas da página do gerador de links (a em uso primeiro). */
  tags: string[] = [];

  constructor(
    private context: BrowserContext,
    private page: Page,
    private sessionFile: string,
  ) {}

  /** POST JSON numa API interna do ML (mesma origem do portal). Serializado e com ritmo controlado. */
  post<T = unknown>(path: string, body: unknown): Promise<PostResult<T>> {
    const run = this.queue.then(() => this.postNow<T>(path, body));
    this.queue = run.catch(() => {});
    return run;
  }

  private async postNow<T>(path: string, body: unknown, retried = false): Promise<PostResult<T>> {
    await this.throttle();
    const res = await this.page.evaluate(
      async ({ path, csrf, body }) => {
        const r = await fetch(path, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify(body),
        });
        return { status: r.status, text: await r.text() };
      },
      { path, csrf: this.csrf, body },
    );
    if (res.status === 401 || res.status === 403) {
      if (retried) throw new SessionExpiredError();
      await this.openPortal(); // novo CSRF, ou detecta que a sessão caiu
      return this.postNow<T>(path, body, true);
    }
    let data: T | null = null;
    try {
      data = JSON.parse(res.text) as T;
    } catch {
      // resposta não-JSON: quem chamou decide pelo status/text
    }
    return { status: res.status, data, text: res.text };
  }

  async openPortal() {
    await this.page.goto(PORTAL_PAGE, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const u = new URL(this.page.url());
    if (!u.pathname.startsWith('/afiliados') || /login|lgz|account-verification/.test(u.pathname)) throw new SessionExpiredError();
    const csrf = await this.page.locator('meta[name="csrf-token"]').getAttribute('content', { timeout: 15_000 }).catch(() => null);
    if (!csrf) throw new Error('CSRF não encontrado na página do portal (o portal mudou?)');
    this.csrf = csrf;
    this.tags = parseAffiliateTags(await this.page.content());
  }

  /** Regrava o storageState: o ML rotaciona cookies, e isso mantém a sessão viva por mais tempo. */
  async persist() {
    const state = await this.context.storageState();
    const tmp = `${this.sessionFile}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, this.sessionFile);
  }

  /** Abre uma página extra na mesma sessão (para navegar sem tirar a página do portal do lugar). */
  async withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    const page = await this.context.newPage();
    try {
      return await fn(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  async close() {
    await this.persist().catch(() => {});
    await this.context.close().catch(() => {});
  }

  private async throttle() {
    const wait = this.lastCall + MIN_INTERVAL_MS + Math.random() * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastCall = Date.now();
  }
}

/**
 * A página do gerador de links embute `"tags":[{"tag":"fulano","in_use":true,…}]`.
 * Devolve as etiquetas com a "em uso" primeiro.
 */
export function parseAffiliateTags(html: string): string[] {
  const m = html.match(/"tags":(\[\{"tag":.*?\}\])/);
  if (!m) return [];
  try {
    const list = JSON.parse(m[1]) as { tag?: string; in_use?: boolean }[];
    return list
      .filter((t) => typeof t.tag === 'string' && t.tag)
      .sort((a, b) => Number(Boolean(b.in_use)) - Number(Boolean(a.in_use)))
      .map((t) => t.tag!);
  } catch {
    return [];
  }
}

/**
 * Confere se um storageState abre o portal de afiliados logado num contexto de DESKTOP novo
 * (é assim que o coletor usa a sessão). Devolve as etiquetas lidas da página.
 */
export async function verifySessionFile(browser: Browser, storageFile: string): Promise<{ ok: boolean; tags: string[]; where: string }> {
  const ctx = await browser.newContext({
    ...BROWSER_PROFILE,
    storageState: storageFile,
    ...(isHeaded() ? {} : { userAgent: userAgentFor(browser.version()) }),
  });
  try {
    const p = await ctx.newPage();
    await p.goto(PORTAL_PAGE, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const u = new URL(p.url());
    const ok = /mercadolivre\.com\.br$/.test(u.host) && u.pathname.startsWith('/afiliados') && !/login|lgz|account-verification/.test(u.pathname);
    return { ok, tags: ok ? parseAffiliateTags(await p.content()) : [], where: u.host + u.pathname };
  } catch (e) {
    return { ok: false, tags: [], where: (e as Error).message };
  } finally {
    await ctx.close().catch(() => {});
  }
}
