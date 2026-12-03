/**
 * Conexão de UM chip com o WhatsApp via Baileys (o número entra como "aparelho conectado").
 *
 * - Credenciais em secrets/wa/<numberId>/. Apagar a pasta = desconectar.
 * - Sem credenciais, só pareia sob pedido do painel (QR ou código), com janela de 3 min.
 * - Reconexão automática com backoff; logout (pelo celular ou painel) apaga as credenciais.
 */
import { rm } from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type ConnectionState,
  type GroupMetadata,
  type WAMessage,
  type WASocket,
  type proto,
} from 'baileys';
import { pino } from 'pino';
import type { NumberStatusUpdate, WaState } from '../db/repos/whatsapp.js';
import { config } from '../shared/config.js';
import type { Logger } from '../shared/log.js';
import { randomBetween, sleep } from '../shared/time.js';

const PAIRING_WINDOW_MS = 3 * 60_000;
const GROUP_CACHE_MS = 30 * 60_000;
const SENT_CACHE_MAX = 300;

export class NotConnectedError extends Error {
  name = 'NotConnectedError';
  constructor() {
    super('WhatsApp desconectado');
  }
}

export type GroupInfo = { jid: string; subject: string; participants: number; isAdmin: boolean; announce: boolean };

/**
 * Versão do WhatsApp Web anunciada na conexão. Vem do PRÓPRIO web.whatsapp.com (a do repositório
 * do Baileys atrasa e, quando o WhatsApp deixa de aceitar, toda conexão nova cai com 405 — foi o
 * que aconteceu em 2026-12-01). Reserva: repositório do Baileys; depois, o padrão do pacote.
 * Fica em cache por processo; um 405 limpa o cache para a próxima tentativa buscar de novo.
 */
let versionPromise: Promise<[number, number, number] | undefined> | null = null;
const waVersion = () =>
  (versionPromise ??= fetchLatestWaWebVersion({})
    .then((v) => (v.isLatest ? v.version : Promise.reject(new Error('sem versão do WA Web'))))
    .catch(() => fetchLatestBaileysVersion().then((v) => v.version))
    .catch(() => undefined));
const forgetWaVersion = () => {
  versionPromise = null;
};

export class WhatsAppConnection {
  state: WaState = 'idle';
  me: { phone: string; name: string | null } | null = null;
  lastError: string | null = null;

  private sock: WASocket | null = null;
  private qr: string | null = null;
  private pairingCode: string | null = null;
  private pairPhone: string | null = null;
  private pairingUntil = 0;
  private retry = 0;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  /** mensagens enviadas (o WhatsApp pede de volta quando algum aparelho falha ao decifrar) */
  private sent = new Map<string, proto.IMessage>();
  private groupCache = new Map<string, { meta: GroupMetadata; at: number }>();
  private readonly authDir: string;
  private readonly baileysLogger;

  constructor(
    readonly numberId: number,
    private log: Logger,
    private onChange: (s: NumberStatusUpdate) => void,
    private onOpen: () => void,
  ) {
    this.authDir = config.waAuthDir(numberId);
    this.baileysLogger = pino({ level: config.waLogLevel });
  }

  get isOpen() {
    return this.state === 'open' && this.sock !== null;
  }

  status(): NumberStatusUpdate {
    const pairing = this.state === 'pairing';
    return {
      state: this.state,
      phone: this.me?.phone ?? null,
      displayName: this.me?.name ?? null,
      qr: pairing && !this.pairPhone ? this.qr : null,
      pairingCode: pairing ? this.pairingCode : null,
      pairingUntil: pairing ? new Date(this.pairingUntil) : null,
      lastError: this.lastError,
    };
  }

  private emit() {
    this.onChange(this.status());
  }

  /** Pedido de pareamento vindo do painel. phone = só dígitos com DDI, para pareamento por código. */
  async startPairing(phone: string | null) {
    if (this.isOpen) return;
    this.pairingUntil = Date.now() + PAIRING_WINDOW_MS;
    this.pairPhone = phone;
    this.pairingCode = null;
    this.qr = null;
    this.lastError = null;
    this.endSocket(); // recomeça do zero (descarta socket em backoff ou pareamento anterior)
    await this.start();
  }

  /** Conecta se houver credenciais salvas (ou se houver pareamento em andamento). */
  async start() {
    if (this.sock || this.stopped) return;
    this.clearReconnect();
    const { state: auth, saveCreds } = await useMultiFileAuthState(this.authDir);
    const paired = Boolean(auth.creds.me);
    if (!paired && Date.now() >= this.pairingUntil) {
      if (this.state !== 'logged_out') this.state = 'idle';
      this.emit();
      return;
    }

    const version = await waVersion();
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, this.baileysLogger) },
      logger: this.baileysLogger,
      browser: Browsers.macOS('Chrome'),
      markOnlineOnConnect: false, // o celular continua recebendo notificações
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false, // não baixa histórico (economiza RAM)
      generateHighQualityLinkPreview: false,
      getMessage: async (key) => (key.id ? this.sent.get(key.id) : undefined),
      cachedGroupMetadata: async (jid) => {
        const c = this.groupCache.get(jid);
        return c && Date.now() - c.at < GROUP_CACHE_MS ? c.meta : undefined;
      },
    });
    this.sock = sock;
    this.state = paired ? 'connecting' : 'pairing';
    this.emit();

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => void this.onUpdate(sock, u, paired));
    sock.ev.on('groups.update', (ups) => ups.forEach((g) => g.id && this.groupCache.delete(g.id)));
    sock.ev.on('group-participants.update', (u) => this.groupCache.delete(u.id));
  }

  private async onUpdate(sock: WASocket, u: Partial<ConnectionState>, paired: boolean) {
    if (sock !== this.sock) return; // socket antigo
    const { connection, lastDisconnect, qr } = u;

    if (qr && !paired) {
      if (Date.now() > this.pairingUntil) {
        this.lastError = 'Tempo de pareamento esgotado. Gere um novo QR/código.';
        this.endSocket();
        this.state = 'idle';
        this.emit();
        return;
      }
      if (this.pairPhone) {
        if (!this.pairingCode) {
          try {
            this.pairingCode = await sock.requestPairingCode(this.pairPhone);
          } catch (e) {
            this.lastError = `Falha ao pedir código: ${(e as Error).message}`;
          }
        }
      } else {
        this.qr = qr;
      }
      this.emit();
    }

    if (connection === 'open') {
      const user = sock.user;
      this.state = 'open';
      this.retry = 0;
      this.qr = null;
      this.pairingCode = null;
      this.pairPhone = null;
      this.pairingUntil = 0;
      this.lastError = null;
      this.me = user ? { phone: jidNormalizedUser(user.id).split('@')[0], name: user.name ?? user.verifiedName ?? null } : null;
      this.emit();
      this.log.info(`conectado como ${this.me?.phone}`);
      this.onOpen();
      return;
    }

    if (connection === 'close') {
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      const reason = lastDisconnect?.error?.message ?? 'desconhecido';
      this.sock = null;
      this.log.info(`conexão fechada (código ${code ?? '—'}: ${reason})`);
      if (code === 405) forgetWaVersion(); // versão recusada: buscar a atual na próxima tentativa
      if (this.stopped) return;

      if (code === DisconnectReason.loggedOut) {
        await this.wipeCredentials();
        this.lastError = 'O número foi desconectado (pelo celular ou pelo painel). Conecte de novo.';
        this.emit();
        return;
      }
      if (code === DisconnectReason.restartRequired) {
        void this.start(); // normal logo após escanear o QR
        return;
      }
      if (!paired && Date.now() > this.pairingUntil) {
        this.state = 'idle';
        this.emit();
        return;
      }
      const base = code === DisconnectReason.connectionReplaced ? 60 : 5 * 2 ** this.retry;
      const delay = Math.min(base, 300) * 1000;
      this.retry++;
      this.state = 'connecting';
      this.lastError = `Reconectando em ${Math.round(delay / 1000)}s (${reason})`;
      this.emit();
      this.reconnectTimer = setTimeout(() => void this.start(), delay);
    }
  }

  /** Grupos em que o número está (ignora comunidades). */
  async fetchGroups(): Promise<GroupInfo[]> {
    const sock = this.sock;
    if (!sock || !this.isOpen) throw new NotConnectedError();
    const all = await sock.groupFetchAllParticipating();
    const meIds = new Set([sock.user?.id, sock.user?.lid].filter((x): x is string => Boolean(x)).map(jidNormalizedUser));
    const out: GroupInfo[] = [];
    for (const meta of Object.values(all)) {
      if (meta.isCommunity) continue;
      this.groupCache.set(meta.id, { meta, at: Date.now() });
      const isAdmin = meta.participants.some(
        (p) => Boolean(p.admin) && [p.id, p.phoneNumber, p.lid].some((x) => x && meIds.has(jidNormalizedUser(x))),
      );
      out.push({
        jid: meta.id,
        subject: meta.subject || '(sem nome)',
        participants: meta.size ?? meta.participants.length,
        isAdmin,
        announce: Boolean(meta.announce),
      });
    }
    return out;
  }

  /** Envia foto + legenda (cai para só texto se a foto falhar). Devolve o id da mensagem. */
  async sendOffer(jid: string, imageUrl: string | null, caption: string): Promise<string> {
    const sock = this.sock;
    if (!sock || !this.isOpen) throw new NotConnectedError();
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
    await sleep(randomBetween(1500, 4000));

    let res: WAMessage | undefined;
    if (imageUrl) {
      try {
        res = await sock.sendMessage(jid, { image: { url: imageUrl }, caption });
      } catch (e) {
        if (!this.isOpen) throw new NotConnectedError();
        this.log.warn(`foto falhou (${(e as Error).message}); enviando só texto`);
      }
    }
    if (!res) res = await sock.sendMessage(jid, { text: caption });
    await sock.sendPresenceUpdate('paused', jid).catch(() => {});

    const id = res?.key?.id ?? '';
    if (id && res?.message) {
      this.sent.set(id, res.message);
      if (this.sent.size > SENT_CACHE_MAX) this.sent.delete(this.sent.keys().next().value!);
    }
    return id;
  }

  async logout() {
    if (this.sock && this.isOpen) {
      await this.sock.logout().catch((e) => this.log.error('erro no logout', e)); // dispara close/loggedOut
    } else {
      this.endSocket();
      await this.wipeCredentials();
      this.emit();
    }
  }

  async stop() {
    this.stopped = true;
    this.endSocket();
  }

  private async wipeCredentials() {
    await rm(this.authDir, { recursive: true, force: true });
    this.me = null;
    this.state = 'logged_out';
    this.groupCache.clear();
  }

  private endSocket() {
    this.clearReconnect();
    const s = this.sock;
    this.sock = null;
    s?.end(undefined);
  }

  private clearReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}
