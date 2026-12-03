import { TZ } from '../../shared/time.js';
import { sql } from '../client.js';

export type WaState = 'idle' | 'pairing' | 'connecting' | 'open' | 'logged_out';

export type WaNumber = {
  id: number;
  clientId: number;
  label: string;
  phone: string | null;
  displayName: string | null;
  state: WaState;
  qr: string | null;
  pairingCode: string | null;
  pairingUntil: Date | null;
  lastError: string | null;
  heartbeatAt: Date | null;
  nextSendAt: Date | null;
  deletedAt: Date | null;
};

type Row = {
  id: string; client_id: string; label: string; phone: string | null; display_name: string | null; state: WaState; qr: string | null;
  pairing_code: string | null; pairing_until: Date | null; last_error: string | null; heartbeat_at: Date | null; next_send_at: Date | null;
  deleted_at: Date | null;
};
const toNumber = (r: Row): WaNumber => ({
  id: Number(r.id),
  clientId: Number(r.client_id),
  label: r.label,
  phone: r.phone,
  displayName: r.display_name,
  state: r.state,
  qr: r.qr,
  pairingCode: r.pairing_code,
  pairingUntil: r.pairing_until,
  lastError: r.last_error,
  heartbeatAt: r.heartbeat_at,
  nextSendAt: r.next_send_at,
  deletedAt: r.deleted_at,
});

/** O sender está vivo para este chip? (heartbeat a cada 30 s) */
export const isSenderAlive = (n: Pick<WaNumber, 'heartbeatAt'>) => Boolean(n.heartbeatAt && Date.now() - n.heartbeatAt.getTime() < 90_000);

export async function listNumbers(clientId: number): Promise<WaNumber[]> {
  return (await sql<Row[]>`SELECT * FROM wa_numbers WHERE client_id = ${clientId} AND deleted_at IS NULL ORDER BY id`).map(toNumber);
}

/** Inclui os apagados (o sender precisa vê-los para desconectar e limpar). */
export async function listAllNumbersForSender(): Promise<WaNumber[]> {
  return (await sql<Row[]>`SELECT * FROM wa_numbers ORDER BY id`).map(toNumber);
}

export async function getNumber(id: number): Promise<WaNumber | null> {
  const [r] = await sql<Row[]>`SELECT * FROM wa_numbers WHERE id = ${id}`;
  return r ? toNumber(r) : null;
}

export async function createNumber(clientId: number, label: string): Promise<number> {
  const [r] = await sql<{ id: string }[]>`INSERT INTO wa_numbers (client_id, label) VALUES (${clientId}, ${label}) RETURNING id`;
  return Number(r.id);
}

export async function softDeleteNumber(clientId: number, id: number) {
  await sql`UPDATE wa_numbers SET deleted_at = now() WHERE id = ${id} AND client_id = ${clientId}`;
}

export async function purgeNumber(id: number) {
  await sql`DELETE FROM wa_numbers WHERE id = ${id} AND deleted_at IS NOT NULL`;
}

export type NumberStatusUpdate = Pick<WaNumber, 'state' | 'phone' | 'displayName' | 'qr' | 'pairingCode' | 'pairingUntil' | 'lastError'>;

export async function updateNumberStatus(id: number, s: NumberStatusUpdate) {
  await sql`
    UPDATE wa_numbers SET state = ${s.state}, phone = COALESCE(${s.phone}, phone), display_name = COALESCE(${s.displayName}, display_name),
      qr = ${s.qr}, pairing_code = ${s.pairingCode}, pairing_until = ${s.pairingUntil}, last_error = ${s.lastError}, heartbeat_at = now()
    WHERE id = ${id}`;
}

export async function heartbeat(ids: number[]) {
  if (ids.length) await sql`UPDATE wa_numbers SET heartbeat_at = now() WHERE id IN ${sql(ids)}`;
}

export async function setNextSendAt(id: number, at: Date | null) {
  await sql`UPDATE wa_numbers SET next_send_at = ${at} WHERE id = ${id}`;
}

// ---- grupos ---------------------------------------------------------------

export type WaGroup = {
  numberId: number;
  jid: string;
  subject: string;
  participants: number | null;
  isAdmin: boolean;
  announce: boolean;
  enabled: boolean;
  leftAt: Date | null;
};

type GroupRow = { number_id: string; jid: string; subject: string; participants: number | null; is_admin: boolean; announce: boolean; enabled: boolean; left_at: Date | null };
const toGroup = (r: GroupRow): WaGroup => ({
  numberId: Number(r.number_id),
  jid: r.jid,
  subject: r.subject,
  participants: r.participants,
  isAdmin: r.is_admin,
  announce: r.announce,
  enabled: r.enabled,
  leftAt: r.left_at,
});

/** O bot consegue postar? (grupo "só admins" exige que o bot seja admin) */
export const canPost = (g: Pick<WaGroup, 'announce' | 'isAdmin' | 'leftAt'>) => g.leftAt === null && (!g.announce || g.isAdmin);

export async function listClientGroups(clientId: number): Promise<WaGroup[]> {
  return (
    await sql<GroupRow[]>`
      SELECT g.* FROM wa_groups g JOIN wa_numbers n ON n.id = g.number_id
      WHERE n.client_id = ${clientId} AND n.deleted_at IS NULL
      ORDER BY g.left_at IS NOT NULL, g.enabled DESC, g.subject`
  ).map(toGroup);
}

/** Grupos para os quais este chip deve postar agora. */
export async function sendableGroups(numberId: number): Promise<WaGroup[]> {
  return (
    await sql<GroupRow[]>`
      SELECT * FROM wa_groups WHERE number_id = ${numberId} AND enabled AND left_at IS NULL AND (NOT announce OR is_admin)
      ORDER BY subject`
  ).map(toGroup);
}

/** Chips do cliente que estão online e têm pelo menos um grupo ligado (destinos das ofertas). */
export async function activeNumberIds(clientId: number): Promise<number[]> {
  const rows = await sql<{ id: string }[]>`
    SELECT DISTINCT n.id FROM wa_numbers n JOIN wa_groups g ON g.number_id = n.id
    WHERE n.client_id = ${clientId} AND n.deleted_at IS NULL AND n.state = 'open'
      AND n.heartbeat_at > now() - interval '5 minutes'
      AND g.enabled AND g.left_at IS NULL AND (NOT g.announce OR g.is_admin)`;
  return rows.map((r) => Number(r.id));
}

export async function setGroupEnabled(clientId: number, numberId: number, jid: string, enabled: boolean): Promise<boolean> {
  const r = await sql`
    UPDATE wa_groups g SET enabled = ${enabled}
    FROM wa_numbers n WHERE n.id = g.number_id AND n.client_id = ${clientId} AND g.number_id = ${numberId} AND g.jid = ${jid}`;
  return r.count > 0;
}

export async function syncGroups(
  numberId: number,
  groups: { jid: string; subject: string; participants: number; isAdmin: boolean; announce: boolean }[],
) {
  await sql.begin(async (tx) => {
    for (const g of groups) {
      await tx`
        INSERT INTO wa_groups (number_id, jid, subject, participants, is_admin, announce, updated_at, left_at)
        VALUES (${numberId}, ${g.jid}, ${g.subject}, ${g.participants}, ${g.isAdmin}, ${g.announce}, now(), NULL)
        ON CONFLICT (number_id, jid) DO UPDATE SET subject = EXCLUDED.subject, participants = EXCLUDED.participants,
          is_admin = EXCLUDED.is_admin, announce = EXCLUDED.announce, updated_at = now(), left_at = NULL`;
    }
    const jids = groups.map((g) => g.jid);
    await tx`
      UPDATE wa_groups SET left_at = now()
      WHERE number_id = ${numberId} AND left_at IS NULL ${jids.length ? tx`AND jid NOT IN ${tx(jids)}` : tx``}`;
  });
}

// ---- envios ---------------------------------------------------------------

export async function sentGroupsForOffer(offerId: number, numberId: number): Promise<Set<string>> {
  const rows = await sql<{ group_jid: string }[]>`
    SELECT group_jid FROM wa_sends WHERE offer_id = ${offerId} AND number_id = ${numberId} AND status = 'sent'`;
  return new Set(rows.map((r) => r.group_jid));
}

export async function recordSend(s: { offerId: number; numberId: number; groupJid: string; ok: boolean; messageId?: string; error?: string }) {
  await sql`
    INSERT INTO wa_sends (offer_id, number_id, group_jid, status, message_id, error)
    VALUES (${s.offerId}, ${s.numberId}, ${s.groupJid}, ${s.ok ? 'sent' : 'failed'}, ${s.messageId ?? null}, ${s.error?.slice(0, 300) ?? null})`;
}

export async function sentTodayByNumber(numberId: number): Promise<number> {
  const [r] = await sql<{ n: string }[]>`
    SELECT count(*) AS n FROM wa_sends
    WHERE number_id = ${numberId} AND status = 'sent' AND sent_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}`;
  return Number(r.n);
}

export type SendLogItem = { sentAt: Date; ok: boolean; error: string | null; groupName: string | null; title: string };

export async function recentSends(clientId: number, limit = 30): Promise<SendLogItem[]> {
  const rows = await sql<{ sent_at: Date; status: string; error: string | null; subject: string | null; title: string }[]>`
    SELECT s.sent_at, s.status, s.error, g.subject, p.title
    FROM wa_sends s JOIN wa_numbers n ON n.id = s.number_id JOIN offers o ON o.id = s.offer_id JOIN products p USING (product_key)
    LEFT JOIN wa_groups g ON g.number_id = s.number_id AND g.jid = s.group_jid
    WHERE n.client_id = ${clientId} ORDER BY s.id DESC LIMIT ${limit}`;
  return rows.map((r) => ({ sentAt: r.sent_at, ok: r.status === 'sent', error: r.error, groupName: r.subject, title: r.title }));
}

export async function sendStatsToday(clientId?: number) {
  const [r] = await sql<{ sent: string; failed: string }[]>`
    SELECT count(*) FILTER (WHERE s.status = 'sent') AS sent, count(*) FILTER (WHERE s.status = 'failed') AS failed
    FROM wa_sends s JOIN wa_numbers n ON n.id = s.number_id
    WHERE s.sent_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}
      ${clientId ? sql`AND n.client_id = ${clientId}` : sql``}`;
  return { sent: Number(r.sent), failed: Number(r.failed) };
}
