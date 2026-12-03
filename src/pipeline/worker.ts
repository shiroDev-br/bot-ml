/**
 * Worker do coletor: um ciclo a cada COLLECT_INTERVAL_MIN (± jitter), só dentro de
 * COLLECT_ACTIVE_HOURS (horário de Brasília). Abre o navegador só durante o ciclo (economiza RAM).
 */
import { migrate, sql } from '../db/client.js';
import { closeAbandonedCycles } from '../db/repos/cycles.js';
import { expireStaleOffers } from '../db/repos/offers.js';
import { closeRabbit, connectRabbit } from '../queue/rabbit.js';
import { collectorConfig } from '../shared/config.js';
import { createLogger, errMsg } from '../shared/log.js';
import { brasiliaHour, sleep } from '../shared/time.js';
import { runCycle } from './cycle.js';

const log = createLogger('worker');
let stopping = false;

/** Espera interrompível (acorda em até 1 s após SIGTERM). */
async function wait(ms: number) {
  const end = Date.now() + ms;
  while (!stopping && Date.now() < end) await sleep(Math.min(1000, end - Date.now()));
}

async function main() {
  await migrate();
  await connectRabbit();
  await closeAbandonedCycles();
  log.info('iniciado');

  while (!stopping) {
    const cfg = collectorConfig();
    const [from, to] = cfg.activeHours;
    const h = brasiliaHour();
    if (h < from || h >= to) {
      log.info(`fora do horário (${h}h; ativo ${from}h–${to}h)`);
      await wait(15 * 60_000);
      continue;
    }

    let failed = false;
    try {
      await expireStaleOffers(6 * 60 + 10);
      await runCycle(log);
    } catch (e) {
      failed = true;
      log.error(`ciclo falhou: ${errMsg(e)}`, (e as Error).name === 'SessionExpiredError' ? undefined : e);
    }
    const jitter = (Math.random() - 0.5) * 0.3; // ±15%
    const waitMin = failed ? Math.max(cfg.intervalMin, 30) : cfg.intervalMin * (1 + jitter);
    log.info(`próximo ciclo em ${waitMin.toFixed(1)} min`);
    await wait(waitMin * 60_000);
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
    await closeRabbit();
    await sql.end({ timeout: 5 });
  });
