/** Cache de links de afiliado por conta (o ML devolve sempre o mesmo link por produto+conta). */
import { sql } from '../client.js';

export async function getCachedLinks(accountId: number, keys: string[]): Promise<Map<string, { shortUrl: string; title: string | null }>> {
  if (!keys.length) return new Map();
  const rows = await sql<{ link_key: string; short_url: string; title: string | null }[]>`
    SELECT link_key, short_url, title FROM affiliate_links WHERE account_id = ${accountId} AND link_key IN ${sql(keys)}`;
  return new Map(rows.map((r) => [r.link_key, { shortUrl: r.short_url, title: r.title }]));
}

export async function saveLink(accountId: number, key: string, shortUrl: string, title: string | null) {
  await sql`
    INSERT INTO affiliate_links (account_id, link_key, short_url, title) VALUES (${accountId}, ${key}, ${shortUrl}, ${title})
    ON CONFLICT (account_id, link_key) DO UPDATE SET short_url = EXCLUDED.short_url`;
}
