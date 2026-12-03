/** Logger de texto simples (legível em `docker compose logs`), com nível via LOG_LEVEL. */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

const threshold = LEVELS[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? LEVELS.info;

export type Logger = Record<Level, (msg: string, err?: unknown) => void> & { child: (scope: string) => Logger };

export function createLogger(scope: string): Logger {
  const write = (level: Level) => (msg: string, err?: unknown) => {
    if (LEVELS[level] < threshold) return;
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}`;
    const detail = err instanceof Error ? `\n${err.stack ?? err.message}` : err !== undefined ? ` ${String(err)}` : '';
    (level === 'error' || level === 'warn' ? console.error : console.log)(line + detail);
  };
  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child: (sub) => createLogger(`${scope}:${sub}`),
  };
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
