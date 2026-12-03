/**
 * Sender: um processo com todos os chips de todos os clientes.
 *
 * - Reconcilia `wa_numbers` a cada 30 s (chip novo → sobe; chip apagado → desconecta e limpa).
 * - Ouve comandos do painel via LISTEN/NOTIFY (parear, desconectar, atualizar grupos).
 * - Heartbeat em wa_numbers.heartbeat_at (o painel mostra "sender fora do ar" se parar).
 * - Cada chip consome a própria fila no ritmo do cliente (ver number-worker.ts).
 */
import { rm } from 'node:fs/promises';
import { migrate, sql } from '../db/client.js';
import { expireStaleOffers } from '../db/repos/offers.js';
import { heartbeat, listAllNumbersForSender, purgeNumber } from '../db/repos/whatsapp.js';
import { closeRabbit, connectRabbit, deleteNumberQueue } from '../queue/rabbit.js';
import { config } from '../shared/config.js';
import { createLogger, errMsg } from '../shared/log.js';
import { sleep } from '../shared/time.js';
import { parseWaCommand, WA_CONTROL_CHANNEL, type WaCommand } from './control.js';
import { NumberWorker } from './number-worker.js';

const log = createLogger('sender');
const workers = new Map<number, NumberWorker>();
let stopping = false;

async function reconcile() {
  const numbers = await listAllNumbersForSender();
  for (const n of numbers) {
    const w = workers.get(n.id);
    if (n.deletedAt) {
      if (w) {
        log.info(`chip #${n.id} apagado: desconectando`);
        await w.conn.logout();
        await w.stop();
        workers.delete(n.id);
      }
      await rm(config.waAuthDir(n.id), { recursive: true, force: true });
      await deleteNumberQueue(n.id);
      await purgeNumber(n.id);
      continue;
    }
    if (!w) {
      const worker = new NumberWorker(n.id, n.clientId, log.child(`chip${n.id}`));
      workers.set(n.id, worker);
      await worker.start().catch((e) => log.error(`chip #${n.id} não iniciou`, e));
    }
  }
}

async function handleCommand(c: WaCommand) {
  if (c.cmd === 'reconcile') return reconcile();
  if (!workers.has(c.numberId)) await reconcile(); // chip recém-criado
  const w = workers.get(c.numberId);
  if (!w) return;
  log.info(`comando ${c.cmd} para o chip #${c.numberId}`);
  if (c.cmd === 'pair') await w.conn.startPairing(c.phone);
  else if (c.cmd === 'logout') await w.conn.logout();
  else if (c.cmd === 'sync_groups') await w.syncGroups();
  else if (c.cmd === 'send_now') await w.sendNow(c.offerId);
}

async function main() {
  await migrate();
  await connectRabbit();
  await reconcile();
  await sql.listen(WA_CONTROL_CHANNEL, (payload) => {
    const c = parseWaCommand(payload);
    if (c) void handleCommand(c).catch((e) => log.error(`comando ${c.cmd} falhou: ${errMsg(e)}`));
  });
  log.info(`iniciado com ${workers.size} chip(s)`);

  let tick = 0;
  while (!stopping) {
    for (let i = 0; i < 30 && !stopping; i++) await sleep(1000); // interrompível pelo SIGTERM
    if (stopping) break;
    tick++;
    try {
      await heartbeat([...workers.keys()]);
      for (const w of workers.values()) void w.couponTick(); // cupons periódicos (cada chip controla o próprio intervalo)
      await reconcile();
      if (tick % 60 === 0) for (const w of workers.values()) if (w.conn.isOpen) await w.syncGroups(); // a cada 30 min
      if (tick % 20 === 0) await expireStaleOffers(6 * 60 + 10); // a fila descarta sem avisar
    } catch (e) {
      log.error(`erro no laço de manutenção: ${errMsg(e)}`);
    }
  }
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    log.info(`${sig} recebido, encerrando…`);
    stopping = true;
  });
}

main()
  .catch((e) => {
    log.error('erro fatal', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const w of workers.values()) await w.stop();
    await closeRabbit();
    await sql.end({ timeout: 5 });
  });
