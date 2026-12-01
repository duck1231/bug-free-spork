import { readFile } from "node:fs/promises";
import pg from "pg";

export type Db = pg.Pool;

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

export async function migrate(db: Db): Promise<void> {
  const sql = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  // Serialize concurrent server starts.
  const c = await db.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727274)");
    await c.query(sql);
  } finally {
    await c.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    c.release();
  }
}

export async function logEvent(
  db: Db,
  e: { userId?: string | null; hostId?: string | null; deviceId?: string | null; event: string; detail?: unknown; ip?: string | null },
): Promise<void> {
  await db.query(
    "INSERT INTO connection_logs (user_id, host_id, device_id, event, detail, ip) VALUES ($1,$2,$3,$4,$5,$6)",
    [e.userId ?? null, e.hostId ?? null, e.deviceId ?? null, e.event, JSON.stringify(e.detail ?? {}), e.ip ?? null],
  );
}
