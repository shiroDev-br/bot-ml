/**
 * Configuração de infraestrutura (variáveis de ambiente). Tudo que é por cliente
 * (filtros, ritmo de envio, rodapé…) fica no banco, na tabela `clients`.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

if (existsSync('.env')) process.loadEnvFile('.env');

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return v;
}

function int(name: string, def: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} precisa ser numérico (recebido: ${raw})`);
  return n;
}

function hours(name: string, def: string): [number, number] {
  const [from, to] = (process.env[name] ?? def).split('-').map(Number);
  if (!(from >= 0 && to <= 24 && from < to)) throw new Error(`${name} inválido (use "7-23")`);
  return [from, to];
}

const secretsDir = path.resolve(process.env.SECRETS_DIR ?? 'secrets');

export const config = {
  port: int('PORT', 8080),
  publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:8080').replace(/\/$/, ''),
  /** Segredo dos links de login do ML (HMAC). */
  loginLinkSecret(): string {
    const s = required('LOGIN_LINK_SECRET');
    if (s.length < 32) throw new Error('LOGIN_LINK_SECRET precisa ter pelo menos 32 caracteres');
    return s;
  },
  loginLinkTtlMin: int('LOGIN_LINK_TTL_MIN', 15),
  mlLoginUrl: process.env.ML_LOGIN_URL ?? 'https://www.mercadolivre.com.br/afiliados',
  databaseUrl: () => required('DATABASE_URL'),
  rabbitUrl: () => required('RABBITMQ_URL'),
  /** Management API do RabbitMQ (profundidade das filas no painel). */
  rabbitManagementUrl: process.env.RABBITMQ_MANAGEMENT_URL ?? 'http://rabbitmq:15672',
  rabbitPassword: process.env.RABBITMQ_PASSWORD ?? '',
  /** Cookies `Secure` (desligar só em desenvolvimento local sem HTTPS). */
  secureCookies: (process.env.PUBLIC_URL ?? '').startsWith('https://'),
  secretsDir,
  /** Sessão (storageState) da conta de afiliado de cada cliente. */
  mlSessionFile: (accountId: number) => path.join(secretsDir, 'ml', `${accountId}.json`),
  /** Credenciais do Baileys de cada chip. */
  waAuthDir: (numberId: number) => path.join(secretsDir, 'wa', String(numberId)),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  waLogLevel: process.env.WA_LOG_LEVEL ?? 'error',
};

/** Parâmetros globais do coletor (a parte por cliente fica em `clients`). */
export const collectorConfig = () => ({
  intervalMin: int('COLLECT_INTERVAL_MIN', 30),
  /** Janela de funcionamento do coletor (horário de Brasília). */
  activeHours: hours('COLLECT_ACTIVE_HOURS', '7-23'),
  pagesExtraCommission: int('COLLECT_PAGES_EXTRA_COMMISSION', 2),
  pagesBestSeller: int('COLLECT_PAGES_BEST_SELLER', 1),
  /** Categorias gerais em rodízio por ciclo (para clientes sem filtro de categoria). */
  generalCategoriesPerCycle: int('COLLECT_CATEGORIES_PER_CYCLE', 2),
  /** Consultas direcionadas (categorias/palavras escolhidas pelos clientes) por ciclo. */
  targetedQueriesPerCycle: int('COLLECT_TARGETED_QUERIES_PER_CYCLE', 8),
  /** Produto visto há mais que isso não entra na seleção (preço pode ter mudado). */
  poolFreshMin: int('COLLECT_POOL_FRESH_MIN', 90),
  /** Teto de ofertas novas por cliente por ciclo. */
  maxOffersPerClientCycle: int('MAX_OFFERS_PER_CYCLE', 12),
});

/**
 * Fingerprint do navegador usado no login E depois pelo coletor/linkgen.
 * A sessão deve ser reutilizada com o mesmo viewport/locale com que foi criada.
 */
export const BROWSER_PROFILE = {
  viewport: { width: 1280, height: 800 },
  locale: 'pt-BR',
  timezoneId: 'America/Sao_Paulo',
} as const;

/** Com DISPLAY (Xvfb na VPS) roda com janela real — o ML bloqueia login em headless. */
export const isHeaded = () => Boolean(process.env.DISPLAY);

/** Opções de launch compartilhadas pelo login remoto e pelo coletor. */
export function browserLaunchOptions() {
  return {
    headless: !isHeaded(),
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      `--window-size=${BROWSER_PROFILE.viewport.width},${BROWSER_PROFILE.viewport.height}`,
    ],
  };
}

/** UA de Chrome desktop "normal" (sem "HeadlessChrome"), com a versão real do Chromium em uso. */
export function userAgentFor(browserVersion: string): string {
  const major = browserVersion.split('.')[0];
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
