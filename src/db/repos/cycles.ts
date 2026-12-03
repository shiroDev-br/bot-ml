import { sql } from '../client.js';

export type CycleStatus = 'running' | 'ok' | 'error' | 'session_expired';

export type Cycle = {
  id: number;
  startedAt: Date;
  finishedAt: Date | null;
  status: CycleStatus;
  queries: number | null;
  fetched: number | null;
  uniqueProducts: number | null;
  candidates: number | null;
  published: number | null;
  error: string | null;
};

export async function startCycle(): Promise<number> {
  const [row] = await sql<{ id: string }[]>`INSERT INTO collect_cycles DEFAULT VALUES RETURNING id`;
  return Number(row.id);
}

export async function finishCycle(
  id: number,
  r: { status: Exclude<CycleStatus, 'running'>; error?: string | null; queries?: number; fetched?: number; unique?: number; candidates?: number; published?: number },
) {
  await sql`
    UPDATE collect_cycles SET finished_at = now(), status = ${r.status}, error = ${r.error?.slice(0, 500) ?? null},
      queries = ${r.queries ?? null}, fetched = ${r.fetched ?? null}, unique_products = ${r.unique ?? null},
      candidates = ${r.candidates ?? null}, published = ${r.published ?? null}
    WHERE id = ${id}`;
}

/** Ciclo que morreu no meio (container reiniciado) fica "running" para sempre: fecha. */
export async function closeAbandonedCycles() {
  await sql`UPDATE collect_cycles SET status = 'error', finished_at = now(), error = 'interrompido'
            WHERE status = 'running' AND started_at < now() - interval '15 minutes'`;
}

export async function listCycles(limit = 40): Promise<Cycle[]> {
  const rows = await sql<
    { id: string; started_at: Date; finished_at: Date | null; status: CycleStatus; queries: number | null; fetched: number | null;
      unique_products: number | null; candidates: number | null; published: number | null; error: string | null }[]
  >`SELECT * FROM collect_cycles ORDER BY id DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: Number(r.id),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status,
    queries: r.queries,
    fetched: r.fetched,
    uniqueProducts: r.unique_products,
    candidates: r.candidates,
    published: r.published,
    error: r.error,
  }));
}
