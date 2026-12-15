import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, migrate, type Db } from "../src/db.js";

process.env.NODE_ENV = "test";

function pgBin(name: string): string {
  try {
    return execFileSync("which", [name]).toString().trim() || name;
  } catch {
    const base = "/usr/lib/postgresql";
    if (existsSync(base)) {
      const v = readdirSync(base).sort().pop();
      if (v) return join(base, v, "bin", name);
    }
    return name;
  }
}

function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as any).port;
      s.close(() => res(p));
    });
  });
}

/** Uses $TEST_DATABASE_URL, or starts a throwaway PostgreSQL cluster. */
export async function startDb(): Promise<{ url: string; stop: () => void }> {
  if (process.env.TEST_DATABASE_URL) return { url: process.env.TEST_DATABASE_URL, stop: () => {} };
  const dir = mkdtempSync(join(tmpdir(), "gbpg-"));
  const port = await freePort();
  const asUser = process.getuid?.() === 0 ? ["-u", "postgres"] : [];
  const run = (bin: string, args: string[]) =>
    asUser.length ? execFileSync("runuser", [...asUser, "--", pgBin(bin), ...args], { stdio: "pipe" }) : execFileSync(pgBin(bin), args, { stdio: "pipe" });
  if (asUser.length) execFileSync("chown", ["postgres", dir]);
  run("initdb", ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  run("pg_ctl", ["-D", join(dir, "data"), "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "-l", join(dir, "log"), "-w", "start"]);
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    stop: () => {
      try { run("pg_ctl", ["-D", join(dir, "data"), "-m", "immediate", "stop"]); } catch {}
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function makeApp(extraEnv: Record<string, string> = {}, opts = {}) {
  const pg = await startDb();
  const db: Db = createPool(pg.url);
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(db);
  const cfg = loadConfig({ JWT_SECRET: "x".repeat(40), DATABASE_URL: pg.url, RATE_LIMIT: "0", PUBLIC_DIR: "/nonexistent", ...extraEnv });
  const { app, hub } = await buildApp(cfg, db, opts);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  return {
    app, hub, db, base, cfg,
    close: async () => { await app.close(); await db.end(); pg.stop(); },
  };
}

export async function api(base: string, method: string, path: string, body?: unknown, auth?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(auth ? { authorization: auth } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
