import { parseFilters, type ClientFilters } from '../../offers/filters.js';
import { TZ } from '../../shared/time.js';
import { sql } from '../client.js';

export type Client = {
  id: number;
  name: string;
  active: boolean;
  sendingPaused: boolean;
  filters: ClientFilters;
  captionFooter: string;
  sendHourFrom: number;
  sendHourTo: number;
  delayMinSec: number;
  delayMaxSec: number;
  dailyLimit: number;
  maxOfferAgeMin: number;
  repostCooldownDays: number;
  /** nunca repete o mesmo produto (código, anúncio ou título) no mesmo dia, nem com queda de preço */
  noSameDayRepeat: boolean;
  /** nome da lista do ML do cliente cujos produtos entram na fila (vazio = não usa) */
  mlListName: string;
  mlListSyncedAt: Date | null;
  mlListItems: number | null;
  mlListError: string | null;
  /** postar cupons de desconto do ML nos grupos, a cada couponIntervalMin */
  couponsEnabled: boolean;
  couponIntervalMin: number;
  createdAt: Date;
};

type Row = {
  id: string; name: string; active: boolean; sending_paused: boolean; filters: unknown; caption_footer: string;
  send_hour_from: number; send_hour_to: number; delay_min_sec: number; delay_max_sec: number; daily_limit: number;
  max_offer_age_min: number; repost_cooldown_days: number; no_same_day_repeat: boolean; created_at: Date;
  ml_list_name: string; ml_list_synced_at: Date | null; ml_list_items: number | null; ml_list_error: string | null;
  coupons_enabled: boolean; coupon_interval_min: number;
};

const toClient = (r: Row): Client => ({
  id: Number(r.id),
  name: r.name,
  active: r.active,
  sendingPaused: r.sending_paused,
  filters: parseFilters(r.filters),
  captionFooter: r.caption_footer,
  sendHourFrom: r.send_hour_from,
  sendHourTo: r.send_hour_to,
  delayMinSec: r.delay_min_sec,
  delayMaxSec: r.delay_max_sec,
  dailyLimit: r.daily_limit,
  maxOfferAgeMin: r.max_offer_age_min,
  repostCooldownDays: r.repost_cooldown_days,
  noSameDayRepeat: r.no_same_day_repeat,
  mlListName: r.ml_list_name,
  mlListSyncedAt: r.ml_list_synced_at,
  mlListItems: r.ml_list_items,
  mlListError: r.ml_list_error,
  couponsEnabled: r.coupons_enabled,
  couponIntervalMin: r.coupon_interval_min,
  createdAt: r.created_at,
});

export async function getClient(id: number): Promise<Client | null> {
  const [r] = await sql<Row[]>`SELECT * FROM clients WHERE id = ${id}`;
  return r ? toClient(r) : null;
}

export async function listActiveClients(): Promise<Client[]> {
  return (await sql<Row[]>`SELECT * FROM clients WHERE active ORDER BY id`).map(toClient);
}

export type ClientOverview = {
  id: number;
  name: string;
  active: boolean;
  sendingPaused: boolean;
  mlStatus: string | null;
  numbers: number;
  numbersOnline: number;
  groupsOn: number;
  sentToday: number;
  queued: number;
};

/** Lista do painel master, com os números de cada cliente. */
export async function listClientsOverview(): Promise<ClientOverview[]> {
  const rows = await sql<
    { id: string; name: string; active: boolean; sending_paused: boolean; ml_status: string | null; numbers: string; online: string; groups_on: string; sent_today: string; queued: string }[]
  >`
    SELECT c.id, c.name, c.active, c.sending_paused, m.status AS ml_status,
      (SELECT count(*) FROM wa_numbers n WHERE n.client_id = c.id AND n.deleted_at IS NULL) AS numbers,
      (SELECT count(*) FROM wa_numbers n WHERE n.client_id = c.id AND n.deleted_at IS NULL AND n.state = 'open'
         AND n.heartbeat_at > now() - interval '90 seconds') AS online,
      (SELECT count(*) FROM wa_groups g JOIN wa_numbers n ON n.id = g.number_id
         WHERE n.client_id = c.id AND n.deleted_at IS NULL AND g.enabled AND g.left_at IS NULL) AS groups_on,
      (SELECT count(*) FROM wa_sends s JOIN wa_numbers n ON n.id = s.number_id
         WHERE n.client_id = c.id AND s.status = 'sent'
           AND s.sent_at >= date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}) AS sent_today,
      (SELECT count(*) FROM offers o WHERE o.client_id = c.id AND o.status = 'queued') AS queued
    FROM clients c LEFT JOIN ml_accounts m ON m.client_id = c.id
    ORDER BY c.active DESC, c.name`;
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    active: r.active,
    sendingPaused: r.sending_paused,
    mlStatus: r.ml_status,
    numbers: Number(r.numbers),
    numbersOnline: Number(r.online),
    groupsOn: Number(r.groups_on),
    sentToday: Number(r.sent_today),
    queued: Number(r.queued),
  }));
}

/** Cria o cliente já com a conta ML (pendente) e o primeiro chip. */
export async function createClient(name: string, filters: ClientFilters): Promise<number> {
  return sql.begin(async (tx) => {
    const [c] = await tx<{ id: string }[]>`INSERT INTO clients (name, filters) VALUES (${name}, ${tx.json(filters)}) RETURNING id`;
    const id = Number(c.id);
    await tx`INSERT INTO ml_accounts (client_id) VALUES (${id})`;
    await tx`INSERT INTO wa_numbers (client_id, label) VALUES (${id}, 'Chip 1')`;
    return id;
  });
}

export async function updateFilters(id: number, filters: ClientFilters, captionFooter: string, mlListName: string) {
  await sql`
    UPDATE clients SET filters = ${sql.json(filters)}, caption_footer = ${captionFooter},
      ml_list_name = ${mlListName},
      ml_list_error = CASE WHEN ml_list_name = ${mlListName} THEN ml_list_error ELSE NULL END
    WHERE id = ${id}`;
}

export async function updateCouponSettings(id: number, enabled: boolean, intervalMin: number) {
  await sql`UPDATE clients SET coupons_enabled = ${enabled}, coupon_interval_min = ${intervalMin} WHERE id = ${id}`;
}

export async function anyClientWantsCoupons(): Promise<boolean> {
  const [r] = await sql`SELECT 1 FROM clients WHERE active AND coupons_enabled LIMIT 1`;
  return Boolean(r);
}

/** Resultado da última leitura da lista do ML (painel mostra). */
export async function recordListSync(id: number, items: number | null, error: string | null) {
  await sql`
    UPDATE clients SET ml_list_synced_at = now(), ml_list_error = ${error?.slice(0, 300) ?? null},
      ml_list_items = COALESCE(${items}, ml_list_items)
    WHERE id = ${id}`;
}

export type SendingSettings = Pick<
  Client,
  'name' | 'active' | 'sendingPaused' | 'sendHourFrom' | 'sendHourTo' | 'delayMinSec' | 'delayMaxSec' | 'dailyLimit' | 'maxOfferAgeMin' | 'repostCooldownDays' | 'noSameDayRepeat'
>;

export async function updateSettings(id: number, s: SendingSettings) {
  await sql`
    UPDATE clients SET name = ${s.name}, active = ${s.active}, sending_paused = ${s.sendingPaused},
      send_hour_from = ${s.sendHourFrom}, send_hour_to = ${s.sendHourTo},
      delay_min_sec = ${s.delayMinSec}, delay_max_sec = ${s.delayMaxSec}, daily_limit = ${s.dailyLimit},
      max_offer_age_min = ${s.maxOfferAgeMin}, repost_cooldown_days = ${s.repostCooldownDays},
      no_same_day_repeat = ${s.noSameDayRepeat}
    WHERE id = ${id}`;
}

export async function setSendingPaused(id: number, paused: boolean) {
  await sql`UPDATE clients SET sending_paused = ${paused} WHERE id = ${id}`;
}
