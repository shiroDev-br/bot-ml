/**
 * Tudo de um chip: conexão, consumo da fila `wa.send.<id>` e ritmo de envio.
 *
 * RabbitMQ com prefetch 1: uma mensagem nunca fica mais de ~15 min sem ack (o RabbitMQ derruba
 * o canal após 30 min); se o envio não estiver liberado nesse prazo, volta para a fila.
 * Reentrega não duplica: wa_sends registra para quais grupos a oferta já foi.
 */
import { getClient, type Client } from '../db/repos/clients.js';
import { getOfferToSend, setOfferStatus, type OfferStatus, type OfferToSend } from '../db/repos/offers.js';
import { recordSend, sendableGroups, sentGroupsForOffer, sentTodayByNumber, setNextSendAt, syncGroups, updateNumberStatus } from '../db/repos/whatsapp.js';
import { formatCaption, formatCouponDigest } from '../offers/format.js';
import { codesForClient, getCouponProducts, lastCouponAt, recordCouponPost } from '../db/repos/coupons.js';
import { shortConditions } from '../coupons/promobit.js';
import { cancelConsumer, consumeNumber, type Delivery } from '../queue/rabbit.js';
import { errMsg, type Logger } from '../shared/log.js';
import { randomBetween, sleep, withinHours } from '../shared/time.js';
import { NotConnectedError, WhatsAppConnection } from './connection.js';

const HOLD_MAX_MS = 15 * 60_000;
const GROUP_GAP_SEC: [number, number] = [15, 45];

/** Status em que a oferta não deve mais sair. 'sent'/'failed' podem vir de OUTRO chip do cliente. */
const isDropped = (s: OfferStatus) => s === 'skipped' || s === 'expired';

type Gate = { ok: true; client: Client } | { ok: false; why: string };

export class NumberWorker {
  readonly conn: WhatsAppConnection;
  private consumerTag: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private nextSlotAt = 0;
  private lastWhy = '';
  private stopped = false;

  constructor(
    readonly numberId: number,
    readonly clientId: number,
    private log: Logger,
  ) {
    this.conn = new WhatsAppConnection(
      numberId,
      log,
      (s) => void updateNumberStatus(numberId, s).catch((e) => log.error('falha ao gravar status', e)),
      () => void this.syncGroups(),
    );
  }

  async start() {
    await this.conn.start();
    this.consumerTag = await consumeNumber(this.numberId, (d) => {
      this.chain = this.chain
        .then(() => this.process(d))
        .catch(async (e) => {
          this.log.error(`erro ao processar oferta: ${errMsg(e)}`, e);
          d.requeue();
          await sleep(10_000);
        });
    });
  }

  async stop() {
    this.stopped = true;
    if (this.consumerTag) await cancelConsumer(this.consumerTag);
    await this.conn.stop();
  }

  async syncGroups() {
    try {
      const groups = await this.conn.fetchGroups();
      await syncGroups(this.numberId, groups);
      this.log.info(`${groups.length} grupos sincronizados`);
    } catch (e) {
      this.log.warn(`não deu para sincronizar grupos: ${errMsg(e)}`);
    }
  }

  private async gate(): Promise<Gate> {
    if (!this.conn.isOpen) return { ok: false, why: 'WhatsApp desconectado' };
    const client = await getClient(this.clientId);
    if (!client || !client.active) return { ok: false, why: 'cliente inativo' };
    if (client.sendingPaused) return { ok: false, why: 'envios pausados' };
    if (!withinHours(client.sendHourFrom, client.sendHourTo)) return { ok: false, why: `fora do horário (${client.sendHourFrom}h–${client.sendHourTo}h)` };
    if ((await sentTodayByNumber(this.numberId)) >= client.dailyLimit) return { ok: false, why: `limite diário atingido (${client.dailyLimit})` };
    if (!(await sendableGroups(this.numberId)).length) return { ok: false, why: 'nenhum grupo ligado' };
    return { ok: true, client };
  }

  private async process({ msg, ack, requeue }: Delivery) {
    let offerId: number;
    try {
      offerId = Number(JSON.parse(msg.content.toString()).offerId);
    } catch {
      return ack(); // mensagem inválida
    }
    const offer = await getOfferToSend(offerId);
    if (!offer || offer.clientId !== this.clientId || isDropped(offer.status)) return ack();

    // espera liberar (conexão, horário, pausa, ritmo) — segurando a mensagem por no máximo HOLD_MAX_MS
    const holdUntil = Date.now() + HOLD_MAX_MS;
    let client: Client;
    for (;;) {
      if (this.stopped) return requeue();
      const g = await this.gate();
      if (g.ok && Date.now() >= this.nextSlotAt) {
        client = g.client;
        break;
      }
      const why = g.ok ? '' : g.why;
      if (why && why !== this.lastWhy) this.log.info(`aguardando: ${why}`);
      this.lastWhy = why;
      if (Date.now() >= holdUntil) return requeue();
      await sleep(5000);
    }
    this.lastWhy = '';

    if (Date.now() - offer.createdAt.getTime() > client.maxOfferAgeMin * 60_000) {
      await setOfferStatus(offer.id, 'expired', 'queued');
      return ack();
    }
    // o cliente pode ter pulado a oferta enquanto esperávamos
    const fresh = await getOfferToSend(offer.id);
    if (!fresh || isDropped(fresh.status)) return ack();

    const r = await this.sendToGroups(offer, client);
    if (r.disconnected) {
      this.log.warn('conexão caiu no meio do envio; oferta volta para a fila');
      return requeue();
    }
    const { sent, attempted } = r;

    // com vários chips, a oferta é "enviada" quando qualquer um deles enviou
    if (sent) await setOfferStatus(offer.id, 'sent');
    else await setOfferStatus(offer.id, 'failed', 'queued');
    ack();
    if (attempted) {
      this.nextSlotAt = Date.now() + randomBetween(client.delayMinSec, client.delayMaxSec) * 1000;
      await setNextSendAt(this.numberId, new Date(this.nextSlotAt));
    }
  }

  /** Manda a oferta para os grupos ligados deste chip (pulando os que já receberam). */
  private async sendToGroups(offer: OfferToSend, client: Client): Promise<{ sent: number; attempted: boolean; disconnected: boolean }> {
    const caption = formatCaption(offer, offer.affiliateUrl, client.captionFooter);
    const groups = await sendableGroups(this.numberId);
    const already = await sentGroupsForOffer(offer.id, this.numberId);
    let sent = already.size;
    let attempted = false;
    for (const g of groups) {
      if (already.has(g.jid)) continue;
      if (attempted) await sleep(randomBetween(...GROUP_GAP_SEC) * 1000);
      attempted = true;
      try {
        const messageId = await this.conn.sendOffer(g.jid, offer.imageUrl, caption);
        await recordSend({ offerId: offer.id, numberId: this.numberId, groupJid: g.jid, ok: true, messageId });
        sent++;
        this.log.info(`✅ #${offer.id} → ${g.subject}: ${offer.title.slice(0, 60)}`);
      } catch (e) {
        if (e instanceof NotConnectedError) return { sent, attempted, disconnected: true };
        await recordSend({ offerId: offer.id, numberId: this.numberId, groupJid: g.jid, ok: false, error: errMsg(e) });
        this.log.warn(`❌ #${offer.id} → ${g.subject}: ${errMsg(e)}`);
      }
    }
    return { sent, attempted, disconnected: false };
  }

  /**
   * Envio manual pelo painel: sai NA HORA, fora da fila (ignora ritmo, horário e pausa).
   * Depois empurra o próximo envio da fila para manter o espaçamento mínimo.
   */
  async sendNow(offerId: number) {
    const offer = await getOfferToSend(offerId);
    if (!offer || offer.clientId !== this.clientId) return;
    const client = await getClient(this.clientId);
    if (!client) return;
    if (!this.conn.isOpen) {
      this.log.warn(`envio manual #${offerId}: WhatsApp desconectado`);
      await setOfferStatus(offerId, 'failed', 'queued');
      return;
    }
    this.log.info(`envio manual #${offerId}: ${offer.title.slice(0, 60)}`);
    const r = await this.sendToGroups(offer, client);
    if (r.sent) await setOfferStatus(offerId, 'sent');
    else await setOfferStatus(offerId, 'failed', 'queued');
    this.nextSlotAt = Math.max(this.nextSlotAt, Date.now() + client.delayMinSec * 1000);
    await setNextSendAt(this.numberId, new Date(this.nextSlotAt));
  }

  private couponBusy = false;

  /**
   * Cupons (chamado a cada 30 s pelo sender): se o cliente ligou os cupons e já passou o intervalo
   * desde a última mensagem de cupons deste chip, posta UMA mensagem com até 10 códigos novos
   * (e os itens de cada um). Respeita pausa e horário de envio.
   */
  async couponTick() {
    if (this.couponBusy || this.stopped || !this.conn.isOpen) return;
    this.couponBusy = true;
    try {
      const client = await getClient(this.clientId);
      if (!client?.active || !client.couponsEnabled || client.sendingPaused || !withinHours(client.sendHourFrom, client.sendHourTo)) return;
      const last = await lastCouponAt(this.numberId);
      if (last && Date.now() - last.getTime() < client.couponIntervalMin * 60_000) return;
      const groups = await sendableGroups(this.numberId);
      if (!groups.length) return;
      const codes = await codesForClient(client.id);
      if (!codes.length) return; // nenhum código novo (o coletor atualiza a cada ciclo)
      const products = await getCouponProducts(client.id, codes.map((c) => c.code));
      const text = formatCouponDigest(
        codes.map((c) => ({
          code: c.code,
          discount: c.discount,
          discountOn: c.discountOn,
          conditions: shortConditions(c.instructions),
          validUntil: c.validUntil,
          products: products.get(c.code) ?? [],
        })),
        client.captionFooter,
      );
      for (const [i, g] of groups.entries()) {
        if (i > 0) await sleep(randomBetween(...GROUP_GAP_SEC) * 1000);
        try {
          await this.conn.sendOffer(g.jid, null, text);
          for (const c of codes) await recordCouponPost({ clientId: client.id, numberId: this.numberId, code: c.code, groupJid: g.jid, ok: true });
          this.log.info(`🎟️ ${codes.length} cupons → ${g.subject}`);
        } catch (e) {
          for (const c of codes) await recordCouponPost({ clientId: client.id, numberId: this.numberId, code: c.code, groupJid: g.jid, ok: false, error: errMsg(e) });
          this.log.warn(`❌ cupons → ${g.subject}: ${errMsg(e)}`);
          if (e instanceof NotConnectedError) break;
        }
      }
    } catch (e) {
      this.log.error(`erro nos cupons: ${errMsg(e)}`);
    } finally {
      this.couponBusy = false;
    }
  }
}
