/**
 * (roda no SEU computador) Login do ML num Chrome local e envio da sessão para a VPS.
 * Para contas em que o ML exige confirmação pelo app/QR na mesma rede do celular.
 *   npm run ml:login-local -- <contaId>
 *
 * 1. Abre um Chrome nesta máquina na página de login do Mercado Livre.
 * 2. O dono da conta faz o login (com o celular dele na mesma rede, se o ML pedir).
 * 3. Ao apertar Enter aqui: confere que está logado, envia a sessão por SSH para a VPS,
 *    onde ela é testada a partir do IP do servidor antes de ser aceita.
 * O arquivo local é apagado no fim. A sessão é uma credencial: nunca mande por WhatsApp/e-mail.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { PORTAL_PAGE, verifySessionFile } from '../mercadolivre/session.js';
import { BROWSER_PROFILE } from '../shared/config.js';

const VPS = process.env.VPS_SSH ?? 'root@187.127.38.71';
const REMOTE_DIR = '/opt/bot-mercadolivre';
const accountId = Number(process.argv[2]);
if (!Number.isInteger(accountId) || accountId <= 0) {
  console.error('Uso: npm run ml:login-local -- <contaId>   (o id aparece no painel/admin; Luís Augusto = 2)');
  process.exit(2);
}

const localFile = path.resolve('secrets', 'ml-local', `${accountId}.json`);
const browser = await chromium.launch({
  headless: false,
  ignoreDefaultArgs: ['--enable-automation'],
  args: ['--disable-blink-features=AutomationControlled'],
});
try {
  const ctx = await browser.newContext({ ...BROWSER_PROFILE });
  const page = await ctx.newPage();
  await page.goto('https://www.mercadolivre.com.br/afiliados', { waitUntil: 'domcontentloaded' });

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`\nConta #${accountId}: faça o login do Mercado Livre na janela que abriu.`);
  console.log('Use e-mail/telefone + senha (não "Entrar com Google"). Se pedir o app/QR, use o celular do dono da conta.');
  await rl.question('Quando aparecer a conta logada, volte aqui e aperte Enter… ');
  rl.close();

  await mkdir(path.dirname(localFile), { recursive: true, mode: 0o700 });
  await writeFile(localFile, JSON.stringify(await ctx.storageState()), { mode: 0o600 });

  const local = await verifySessionFile(browser, localFile);
  if (!local.ok) throw new Error(`o login não foi concluído (a página foi para ${local.where}). Termine o login e rode de novo.`);
  console.log(`Logado. Etiqueta: ${local.tags[0] ?? '(não encontrada)'}. Enviando para o servidor…`);

  const remoteNew = `${REMOTE_DIR}/secrets/ml/${accountId}.json.new`;
  const up = spawnSync('scp', ['-q', localFile, `${VPS}:${remoteNew}`], { stdio: 'inherit' });
  if (up.status !== 0) throw new Error('falha no envio por SSH (scp).');
  const install = spawnSync(
    'ssh',
    [VPS, `chmod 600 ${remoteNew} && cd ${REMOTE_DIR} && docker compose run --rm --no-deps -T web xvfb-run -a npm run -s ml:install -- ${accountId}`],
    { stdio: 'inherit' },
  );
  process.exitCode = install.status ?? 1;
} catch (e) {
  console.error(`ERRO: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await unlink(localFile).catch(() => {});
  await browser.close();
}
