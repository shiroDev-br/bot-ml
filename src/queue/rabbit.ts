/**
 * RabbitMQ (amqplib + amqp-connection-manager para reconexão automática).
 *
 * Uma fila por chip: `wa.send.<numberId>`. O coletor publica `{ offerId }` na fila de cada chip
 * do cliente que tem grupos ligados; o sender consome cada fila com prefetch 1 no ritmo do cliente.
 * TTL de 6 h (oferta velha não vale postar) e no máximo 300 mensagens (descarta as mais antigas).
 */
import amqp, { type AmqpConnectionManager, type ChannelWrapper } from 'amqp-connection-manager';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { config } from '../shared/config.js';
import { createLogger } from '../shared/log.js';

const log = createLogger('rabbit');

export const SEND_QUEUE_TTL_MS = 6 * 60 * 60 * 1000;
const SEND_QUEUE_OPTIONS = {
  durable: true,
  arguments: { 'x-message-ttl': SEND_QUEUE_TTL_MS, 'x-max-length': 300, 'x-overflow': 'drop-head' },
};

export const sendQueueName = (numberId: number) => `wa.send.${numberId}`;

export type SendMessage = { offerId: number };

let conn: AmqpConnectionManager | null = null;
let channel: ChannelWrapper | null = null;
const declared = new Set<string>();

export async function connectRabbit(): Promise<ChannelWrapper> {
  if (channel) return channel;
  conn = amqp.connect([config.rabbitUrl()]);
  conn.on('disconnect', ({ err }) => log.warn(`desconectado: ${err?.message}`));
  channel = conn.createChannel({
    json: true,
    // ao reconectar, as filas são declaradas de novo
    setup: async (ch: ConfirmChannel) => {
      for (const q of declared) await ch.assertQueue(q, SEND_QUEUE_OPTIONS);
    },
  });
  await channel.waitForConnect();
  return channel;
}

async function ensureQueue(ch: ChannelWrapper, name: string) {
  if (declared.has(name)) return;
  await ch.assertQueue(name, SEND_QUEUE_OPTIONS);
  declared.add(name);
}

export async function publishToNumber(numberId: number, msg: SendMessage) {
  const ch = await connectRabbit();
  const q = sendQueueName(numberId);
  await ensureQueue(ch, q);
  await ch.sendToQueue(q, msg, { persistent: true, contentType: 'application/json' });
}

export type Delivery = { msg: ConsumeMessage; ack: () => void; requeue: () => void };

/** Consome a fila do chip com prefetch 1. Devolve a tag do consumer (para cancelar). */
export async function consumeNumber(numberId: number, onMessage: (d: Delivery) => void): Promise<string> {
  const ch = await connectRabbit();
  const q = sendQueueName(numberId);
  await ensureQueue(ch, q);
  const { consumerTag } = await ch.consume(
    q,
    (msg) => {
      let done = false;
      const settle = (fn: () => void) => () => {
        if (done) return;
        done = true;
        try {
          fn();
        } catch (e) {
          log.warn(`falha no ack/nack (canal reconectado?): ${(e as Error).message}`);
        }
      };
      onMessage({ msg, ack: settle(() => ch.ack(msg)), requeue: settle(() => ch.nack(msg, false, true)) });
    },
    { prefetch: 1 },
  );
  return consumerTag;
}

export async function cancelConsumer(tag: string) {
  await channel?.cancel(tag).catch(() => {});
}

export async function deleteNumberQueue(numberId: number) {
  const ch = await connectRabbit();
  const q = sendQueueName(numberId);
  declared.delete(q);
  await ch.deleteQueue(q).catch(() => {});
}

/** Profundidade das filas pela API de gestão (painel). null se indisponível. */
export async function queueDepths(): Promise<Map<string, number> | null> {
  if (!config.rabbitPassword) return null;
  try {
    const r = await fetch(`${config.rabbitManagementUrl}/api/queues/%2F?columns=name,messages`, {
      headers: { authorization: 'Basic ' + Buffer.from(`bot:${config.rabbitPassword}`).toString('base64') },
      signal: AbortSignal.timeout(2000),
    });
    if (!r.ok) return null;
    const list = (await r.json()) as { name: string; messages?: number }[];
    return new Map(list.map((q) => [q.name, q.messages ?? 0]));
  } catch {
    return null;
  }
}

export async function closeRabbit() {
  await channel?.close().catch(() => {});
  await conn?.close().catch(() => {});
  channel = null;
  conn = null;
  declared.clear();
}
