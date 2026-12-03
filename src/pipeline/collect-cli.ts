/**
 * Roda UM ciclo do coletor agora.
 *   npm run collect -- --dry-run   → descobre e pontua, mas não gera link, não grava oferta, não publica
 *   npm run collect                → ciclo real
 */
import { migrate, sql } from '../db/client.js';
import { closeRabbit } from '../queue/rabbit.js';
import { createLogger, errMsg } from '../shared/log.js';
import { runCycle } from './cycle.js';

const log = createLogger('collect');
const dryRun = process.argv.includes('--dry-run');
try {
  await migrate();
  const t0 = Date.now();
  const s = await runCycle(log, { dryRun });
  console.log(`\n=== ${s.published} ofertas ${dryRun ? '(dry-run)' : 'publicadas'} em ${((Date.now() - t0) / 1000).toFixed(0)}s ===`);
  for (const c of s.clients) console.log(`  ${c.name}: ${c.published} publicadas, ${c.candidates} candidatas${c.note ? ` — ${c.note}` : ''}`);
} catch (e) {
  log.error(errMsg(e));
  process.exitCode = 1;
} finally {
  await closeRabbit();
  await sql.end();
}
