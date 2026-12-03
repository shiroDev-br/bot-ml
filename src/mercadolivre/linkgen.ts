/**
 * Gerador de links de afiliado do Mercado Livre.
 *
 * Não existe API pública: usamos a mesma chamada interna do "Gerador de links" do portal
 * (POST /affiliate-program/api/v2/affiliates/linkbuilder/createLink) com a sessão da conta do cliente.
 * Links já gerados ficam em `affiliate_links` (por conta).
 */
import { getCachedLinks, saveLink } from '../db/repos/links.js';
import { normalizeProductUrl } from './product-url.js';
import type { MlSession } from './session.js';

const CREATE_LINK_PATH = '/affiliate-program/api/v2/affiliates/linkbuilder/createLink';
const BATCH_SIZE = 10;

export type LinkResult =
  | { input: string; ok: true; key: string; shortUrl: string; title?: string; cached: boolean }
  | { input: string; ok: false; error: string };

type CreateLinkResponse = { urls?: { short_url?: string; title?: string; message?: string }[]; message?: string };
type One = { shortUrl: string; title?: string } | { error: string };

export class AffiliateLinkGenerator {
  constructor(
    private session: MlSession,
    private accountId: number,
    private tag: string,
  ) {}

  async generate(inputs: string[]): Promise<LinkResult[]> {
    const results = new Map<number, LinkResult>();
    const pending: { idx: number; input: string; key: string; url: string }[] = [];

    const normalized = inputs.map((input) => ({ input, n: normalizeProductUrl(input) }));
    const cached = await getCachedLinks(this.accountId, normalized.flatMap(({ n }) => (n.ok ? [n.key] : [])));

    normalized.forEach(({ input, n }, idx) => {
      if (!n.ok) return results.set(idx, { input, ok: false, error: n.reason });
      const hit = cached.get(n.key);
      if (hit) return results.set(idx, { input, ok: true, key: n.key, shortUrl: hit.shortUrl, title: hit.title ?? undefined, cached: true });
      pending.push({ idx, input, key: n.key, url: n.url });
    });

    const unique = [...new Map(pending.map((p) => [p.key, p])).values()];
    const byKey = new Map<string, One>();
    for (let i = 0; i < unique.length; i += BATCH_SIZE) {
      const batch = unique.slice(i, i + BATCH_SIZE);
      const out = await this.createLinks(batch.map((b) => b.url));
      batch.forEach((b, j) => byKey.set(b.key, out[j]));
    }

    for (const p of pending) {
      const r = byKey.get(p.key);
      if (r && 'shortUrl' in r) {
        await saveLink(this.accountId, p.key, r.shortUrl, r.title ?? null);
        results.set(p.idx, { input: p.input, ok: true, key: p.key, shortUrl: r.shortUrl, title: r.title, cached: false });
      } else {
        results.set(p.idx, { input: p.input, ok: false, error: r && 'error' in r ? r.error : 'sem resposta' });
      }
    }
    return inputs.map((_, i) => results.get(i)!);
  }

  /** Uma chamada ao portal. Se o lote todo for rejeitado (400), refaz URL por URL para isolar a inválida. */
  private async createLinks(urls: string[]): Promise<One[]> {
    const res = await this.session.post<CreateLinkResponse>(CREATE_LINK_PATH, { urls, tag: this.tag });
    if (res.status === 400 && urls.length > 1) {
      const out: One[] = [];
      for (const u of urls) out.push((await this.createLinks([u]))[0]);
      return out;
    }
    if (res.status !== 200 || !res.data) {
      const msg = res.status === 400 ? (res.data?.message ?? res.text.slice(0, 120)) : `HTTP ${res.status}: ${res.text.slice(0, 120)}`;
      return urls.map(() => ({ error: msg }));
    }
    const list = res.data.urls ?? [];
    return urls.map((_, i) => {
      const it = list[i];
      return it?.short_url ? { shortUrl: it.short_url, title: it.title } : { error: it?.message ?? 'resposta sem short_url' };
    });
  }
}
