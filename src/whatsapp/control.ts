/**
 * Comandos do painel para o sender, via Postgres LISTEN/NOTIFY (canal `wa_control`).
 * O sender também reconcilia a tabela wa_numbers a cada 30 s, então um comando perdido
 * (sender reiniciando) não deixa nada inconsistente — no máximo o usuário clica de novo.
 */
import { sql } from '../db/client.js';

export const WA_CONTROL_CHANNEL = 'wa_control';

export type WaCommand =
  | { cmd: 'pair'; numberId: number; phone: string | null }
  | { cmd: 'logout'; numberId: number }
  | { cmd: 'sync_groups'; numberId: number }
  | { cmd: 'send_now'; numberId: number; offerId: number }
  | { cmd: 'reconcile' };

export async function sendWaCommand(c: WaCommand) {
  await sql.notify(WA_CONTROL_CHANNEL, JSON.stringify(c));
}

export function parseWaCommand(payload: string): WaCommand | null {
  try {
    const c = JSON.parse(payload) as WaCommand;
    if (c.cmd === 'reconcile') return c;
    if (!Number.isInteger((c as { numberId?: number }).numberId)) return null;
    if (c.cmd === 'pair') return { cmd: 'pair', numberId: c.numberId, phone: typeof c.phone === 'string' ? c.phone.replace(/\D/g, '') || null : null };
    if (c.cmd === 'logout' || c.cmd === 'sync_groups') return { cmd: c.cmd, numberId: c.numberId };
    if (c.cmd === 'send_now' && Number.isInteger(c.offerId)) return { cmd: 'send_now', numberId: c.numberId, offerId: c.offerId };
    return null;
  } catch {
    return null;
  }
}
