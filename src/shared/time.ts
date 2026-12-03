export const TZ = 'America/Sao_Paulo';

const hourFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: TZ });

/** Hora atual (0–23) no horário de Brasília. */
export function brasiliaHour(d = new Date()): number {
  return Number(hourFmt.format(d)) % 24;
}

export function withinHours(from: number, to: number, d = new Date()): boolean {
  const h = brasiliaHour(d);
  return h >= from && h < to;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Inteiro aleatório em [min, max]. */
export function randomBetween(min: number, max: number): number {
  return min + Math.random() * Math.max(0, max - min);
}
