/**
 * (roda na VPS) Instala uma sessão do ML enviada de fora — ex.: login feito no computador do cliente.
 *   docker compose run --rm --no-deps -T web xvfb-run -a npm run -s ml:install -- <contaId>
 * (container avulso: não reinicia o painel)
 * Lê secrets/ml/<contaId>.json.new, testa num navegador de desktop DAQUI (mesmo IP do coletor) e só
 * então substitui a sessão da conta. Se o ML não aceitar, descarta o arquivo.
 */
import { existsSync } from 'node:fs';
import { chmod, rename, unlink, writeFile } from 'node:fs/promises';
import { sql } from '../db/client.js';
import { getAccount, markAccountOk, markSessionSaved } from '../db/repos/ml-accounts.js';
import { chromium } from 'playwright';
import { verifySessionFile } from '../mercadolivre/session.js';
import { browserLaunchOptions, config } from '../shared/config.js';

const accountId = Number(process.argv[2]);
const file = config.mlSessionFile(accountId);
const candidate = `${file}.new`;
try {
  if (!Number.isInteger(accountId) || !(await getAccount(accountId))) throw new Error(`conta #${process.argv[2]} não existe`);
  if (!existsSync(candidate)) throw new Error(`arquivo ${candidate} não encontrado`);
  const browser = await chromium.launch(browserLaunchOptions());
  const check = await verifySessionFile(browser, candidate).finally(() => browser.close());
  if (!check.ok) {
    await unlink(candidate).catch(() => {});
    console.log(`RECUSADA: o Mercado Livre não aceitou a sessão a partir do servidor (${check.where}).`);
    process.exitCode = 1;
  } else {
    await rename(candidate, file);
    await chmod(file, 0o600);
    await writeFile(file.replace(/\.json$/, '.meta.json'), JSON.stringify({ savedAt: new Date().toISOString(), via: 'login local + upload' }, null, 2), { mode: 0o600 });
    await markSessionSaved(accountId);
    await markAccountOk(accountId, check.tags[0] ?? null);
    console.log(`OK: sessão da conta #${accountId} instalada e funcionando no servidor (etiqueta: ${check.tags[0] ?? 'não encontrada'}).`);
  }
} catch (e) {
  console.log(`ERRO: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
