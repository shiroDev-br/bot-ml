/** Roteador mínimo + contexto de requisição (sem framework: o painel é pequeno e server-side). */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { User } from '../db/repos/users.js';
import { Html } from './html.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Flash = { type: 'ok' | 'error' | 'info'; msg: string };

export type Ctx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  user: User | null;
  flash: Flash | null;
  /** corpo de formulário (urlencoded), lido sob demanda */
  form: () => Promise<URLSearchParams>;
  ip: string;
};

export type Handler = (ctx: Ctx) => Promise<void> | void;
type Route = { method: string; re: RegExp; keys: string[]; handler: Handler };

export class Router {
  private routes: Route[] = [];

  on(method: 'GET' | 'POST', path: string, handler: Handler) {
    const keys: string[] = [];
    const re = new RegExp(
      '^' +
        path.replace(/:(\w+)/g, (_, k: string) => {
          keys.push(k);
          return '([^/]+)';
        }) +
        '/?$',
    );
    this.routes.push({ method, re, keys, handler });
    return this;
  }
  get = (path: string, h: Handler) => this.on('GET', path, h);
  post = (path: string, h: Handler) => this.on('POST', path, h);

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = pathname.match(r.re);
      if (m) return { handler: r.handler, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
    }
    return null;
  }
}

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https://*.mlstatic.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
};

export function sendHtml(ctx: Ctx, body: Html, status = 200) {
  ctx.res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html>' + body.value);
}

export function sendJson(ctx: Ctx, data: unknown, status = 200) {
  ctx.res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' }).end(JSON.stringify(data));
}

export function redirect(ctx: Ctx, location: string, flash?: Flash) {
  const headers: Record<string, string | string[]> = { ...SECURITY_HEADERS, Location: location };
  if (flash) headers['Set-Cookie'] = flashCookie(flash);
  ctx.res.writeHead(303, headers).end();
}

// ---- flash (mensagem de uma requisição para a próxima) -----------------------

export const FLASH_COOKIE = 'flash';
export function flashCookie(f: Flash | null) {
  if (!f) return `${FLASH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;
  return `${FLASH_COOKIE}=${Buffer.from(JSON.stringify(f)).toString('base64url')}; Path=/; Max-Age=60; HttpOnly; SameSite=Lax`;
}
export function readFlash(cookies: Record<string, string>): Flash | null {
  const v = cookies[FLASH_COOKIE];
  if (!v) return null;
  try {
    const f = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) as Flash;
    return typeof f.msg === 'string' && ['ok', 'error', 'info'].includes(f.type) ? { type: f.type, msg: f.msg.slice(0, 300) } : null;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function readBody(req: IncomingMessage, limit = 32 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Corpo muito grande'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Basic Auth/cookies não protegem contra CSRF: POST precisa vir da própria origem. */
export function sameOrigin(req: IncomingMessage): boolean {
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  const origin = req.headers.origin && req.headers.origin !== 'null' ? req.headers.origin : undefined;
  const src = origin ?? req.headers.referer;
  if (!src || !host) return false;
  try {
    return new URL(src).host === host;
  } catch {
    return false;
  }
}

/** Inteiro positivo de um parâmetro de rota (404 se inválido). */
export function idParam(ctx: Ctx, name: string): number {
  const v = ctx.params[name];
  if (!/^\d{1,12}$/.test(v ?? '')) throw new HttpError(404, 'Não encontrado');
  return Number(v);
}
