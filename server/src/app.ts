import { existsSync } from "node:fs";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Config } from "./config.js";
import { type Db, logEvent } from "./db.js";
import { Hub } from "./hub.js";
import {
  hashPassword, pairingCode, randomToken, safeEqual, sha256, signAccess, turnCredentials,
  validEmail, validPassword, verifyAccess, verifyPassword,
} from "./security.js";

export interface AppOptions {
  /** Override JWKS lookups for Google/Apple ID tokens (used by tests). */
  oidcKeys?: Partial<Record<"google" | "apple", JWTVerifyGetKey>>;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: { id: string; deviceId: string };
    hostAuth?: { id: string; userId: string | null };
  }
}

const OIDC = {
  google: { jwks: "https://www.googleapis.com/oauth2/v3/certs", issuer: ["https://accounts.google.com", "accounts.google.com"] },
  apple: { jwks: "https://appleid.apple.com/auth/keys", issuer: ["https://appleid.apple.com"] },
} as const;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const bad = (msg: string) => new HttpError(400, msg);
const str = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined);

export async function buildApp(cfg: Config, db: Db, opts: AppOptions = {}): Promise<{ app: FastifyInstance; hub: Hub }> {
  const app = Fastify({ logger: process.env.NODE_ENV === "test" ? false : { level: "info" }, trustProxy: cfg.trustProxy, bodyLimit: 4 * 1024 * 1024 });
  const hub = new Hub(db, cfg);

  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof HttpError ? err.status : err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) app.log.error(err);
    reply.status(status).send({ error: status >= 500 ? "internal error" : err.message });
  });

  await app.register(rateLimit, { global: cfg.rateLimit, max: 600, timeWindow: "1 minute" });
  const strict = (max: number, timeWindow: string, key?: (r: FastifyRequest) => string) =>
    cfg.rateLimit ? { config: { rateLimit: { max, timeWindow, ...(key ? { keyGenerator: key } : {}) } } } : {};
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  // ---- auth helpers -------------------------------------------------------
  const requireUser = async (req: FastifyRequest) => {
    const h = req.headers.authorization ?? "";
    if (!h.startsWith("Bearer ")) throw new HttpError(401, "missing token");
    let claims;
    try { claims = await verifyAccess(cfg.jwtSecret, h.slice(7)); } catch { throw new HttpError(401, "invalid or expired token"); }
    const r = await db.query("SELECT 1 FROM devices WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL", [claims.did, claims.sub]);
    if (!r.rowCount) throw new HttpError(401, "device signed out");
    req.user = { id: claims.sub, deviceId: claims.did };
  };
  const requireHost = async (req: FastifyRequest) => {
    const h = req.headers.authorization ?? "";
    const m = /^Host ([0-9a-f-]{36}):(.+)$/.exec(h);
    if (!m) throw new HttpError(401, "missing host credentials");
    const r = await db.query("SELECT user_id, secret_hash FROM hosts WHERE id=$1 AND revoked_at IS NULL", [m[1]]);
    if (!r.rowCount || !safeEqual(sha256(m[2]), r.rows[0].secret_hash)) throw new HttpError(401, "invalid host credentials");
    req.hostAuth = { id: m[1], userId: r.rows[0].user_id };
  };
  const userOf = (req: FastifyRequest) => req.user!;
  const ownHost = async (req: FastifyRequest, hostId: string) => {
    const r = await db.query("SELECT * FROM hosts WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL", [hostId, userOf(req).id]).catch(() => ({ rowCount: 0, rows: [] }));
    if (!r.rowCount) throw new HttpError(404, "computer not found");
    return r.rows[0];
  };

  const issueSession = async (userId: string, body: any, ip: string) => {
    const refresh = randomToken();
    const name = str(body?.deviceName, 80) ?? "Web browser";
    const platform = str(body?.platform, 30) ?? "web";
    const r = await db.query(
      `INSERT INTO devices (user_id, name, platform, refresh_token_hash, refresh_expires_at, last_ip)
       VALUES ($1,$2,$3,$4, now() + make_interval(days => $5), $6) RETURNING id`,
      [userId, name, platform, sha256(refresh), cfg.refreshTtlDays, ip],
    );
    const deviceId = r.rows[0].id as string;
    await logEvent(db, { userId, deviceId, event: "login", detail: { platform }, ip });
    return { accessToken: await signAccess(cfg.jwtSecret, { sub: userId, did: deviceId }, cfg.accessTtlSec), refreshToken: refresh, deviceId, expiresIn: cfg.accessTtlSec };
  };

  // ---- public config --------------------------------------------------------
  app.get("/api/config", async () => ({ googleClientId: cfg.googleClientId || null, appleClientId: cfg.appleClientId || null }));
  app.get("/api/health", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });

  // ---- accounts -------------------------------------------------------------
  app.post("/api/auth/register", strict(10, "1 minute"), async (req: any) => {
    const { email, password, displayName } = req.body ?? {};
    if (!validEmail(email)) throw bad("A valid email address is required");
    if (!validPassword(password)) throw bad("Password must be at least 10 characters");
    const hash = await hashPassword(password);
    let r;
    try {
      r = await db.query("INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING id",
        [email.toLowerCase(), hash, str(displayName, 60) ?? email.split("@")[0]]);
    } catch (e: any) {
      if (e.code === "23505") throw new HttpError(409, "An account with this email already exists");
      throw e;
    }
    return issueSession(r.rows[0].id, req.body, req.ip);
  });

  app.post("/api/auth/login", strict(10, "1 minute"), async (req: any) => {
    const { email, password } = req.body ?? {};
    if (!validEmail(email) || typeof password !== "string") throw bad("Email and password are required");
    const r = await db.query("SELECT id, password_hash FROM users WHERE lower(email)=lower($1)", [email]);
    const ok = await verifyPassword(password, r.rows[0]?.password_hash ?? null);
    if (!ok) {
      if (r.rowCount) await logEvent(db, { userId: r.rows[0].id, event: "login.failed", ip: req.ip });
      throw new HttpError(401, "Wrong email or password");
    }
    return issueSession(r.rows[0].id, req.body, req.ip);
  });

  app.post("/api/auth/oidc", strict(20, "1 minute"), async (req: any) => {
    const provider = req.body?.provider as "google" | "apple";
    const idToken = str(req.body?.idToken, 8192);
    const clientId = provider === "google" ? cfg.googleClientId : provider === "apple" ? cfg.appleClientId : "";
    if (!idToken || !clientId) throw bad("Sign-in provider not configured");
    const keys = opts.oidcKeys?.[provider] ?? createRemoteJWKSet(new URL(OIDC[provider].jwks));
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, keys, { issuer: [...OIDC[provider].issuer], audience: clientId }));
    } catch {
      throw new HttpError(401, "Invalid sign-in token");
    }
    const sub = String(payload.sub ?? "");
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    const verified = payload.email_verified === true || payload.email_verified === "true";
    if (!sub) throw new HttpError(401, "Invalid sign-in token");
    let userId: string | undefined = (await db.query("SELECT user_id FROM oauth_identities WHERE provider=$1 AND subject=$2", [provider, sub])).rows[0]?.user_id;
    if (!userId) {
      if (!email || !verified) throw bad("Your account has no verified email address");
      // Link to an existing account only through a verified email.
      userId = (await db.query("SELECT id FROM users WHERE lower(email)=$1", [email])).rows[0]?.id;
      if (!userId) {
        userId = (await db.query("INSERT INTO users (email, display_name) VALUES ($1,$2) RETURNING id",
          [email, str(payload.name, 60) ?? email.split("@")[0]])).rows[0].id;
      }
      await db.query("INSERT INTO oauth_identities (provider, subject, user_id) VALUES ($1,$2,$3)", [provider, sub, userId]);
    }
    return issueSession(userId!, req.body, req.ip);
  });

  app.post("/api/auth/refresh", strict(30, "1 minute"), async (req: any) => {
    const token = str(req.body?.refreshToken, 200);
    if (!token) throw bad("refreshToken required");
    const next = randomToken();
    // Rotate atomically; an old (stolen/replayed) token no longer matches.
    const r = await db.query(
      `UPDATE devices SET refresh_token_hash=$2, last_seen_at=now(), last_ip=$3,
              refresh_expires_at = now() + make_interval(days => $4)
       WHERE refresh_token_hash=$1 AND revoked_at IS NULL AND refresh_expires_at > now()
       RETURNING id, user_id`,
      [sha256(token), sha256(next), req.ip, cfg.refreshTtlDays],
    );
    if (!r.rowCount) throw new HttpError(401, "Session expired, please sign in again");
    const { id, user_id } = r.rows[0];
    return { accessToken: await signAccess(cfg.jwtSecret, { sub: user_id, did: id }, cfg.accessTtlSec), refreshToken: next, deviceId: id, expiresIn: cfg.accessTtlSec };
  });

  app.post("/api/auth/logout", { preHandler: requireUser }, async (req) => {
    const u = userOf(req);
    await db.query("UPDATE devices SET revoked_at=now() WHERE id=$1", [u.deviceId]);
    hub.revokeDevice(u.deviceId);
    await logEvent(db, { userId: u.id, deviceId: u.deviceId, event: "logout", ip: req.ip });
    return { ok: true };
  });

  app.get("/api/me", { preHandler: requireUser }, async (req) => {
    const r = await db.query("SELECT id, email, display_name, settings, created_at, password_hash IS NOT NULL AS has_password FROM users WHERE id=$1", [userOf(req).id]);
    const u = r.rows[0];
    const ids = await db.query("SELECT provider FROM oauth_identities WHERE user_id=$1", [u.id]);
    return { id: u.id, email: u.email, displayName: u.display_name, settings: u.settings, createdAt: u.created_at, hasPassword: u.has_password, providers: ids.rows.map((x) => x.provider), deviceId: userOf(req).deviceId };
  });

  app.patch("/api/me", { preHandler: requireUser }, async (req: any) => {
    const name = str(req.body?.displayName, 60);
    if (!name) throw bad("displayName required");
    await db.query("UPDATE users SET display_name=$2 WHERE id=$1", [userOf(req).id, name]);
    return { ok: true };
  });

  app.put("/api/me/settings", { preHandler: requireUser }, async (req: any) => {
    const s = req.body;
    if (!s || typeof s !== "object" || Array.isArray(s)) throw bad("settings object required");
    if (JSON.stringify(s).length > 256 * 1024) throw bad("settings too large");
    await db.query("UPDATE users SET settings=$2 WHERE id=$1", [userOf(req).id, JSON.stringify(s)]);
    hub.toUser(userOf(req).id, { type: "settings.updated", deviceId: userOf(req).deviceId });
    return { ok: true };
  });

  app.post("/api/me/password", { preHandler: requireUser, ...strict(5, "1 minute") }, async (req: any) => {
    const { currentPassword, newPassword } = req.body ?? {};
    const r = await db.query("SELECT password_hash FROM users WHERE id=$1", [userOf(req).id]);
    if (r.rows[0].password_hash && !(await verifyPassword(String(currentPassword ?? ""), r.rows[0].password_hash))) throw new HttpError(401, "Current password is wrong");
    if (!validPassword(newPassword)) throw bad("Password must be at least 10 characters");
    await db.query("UPDATE users SET password_hash=$2 WHERE id=$1", [userOf(req).id, await hashPassword(newPassword)]);
    // Sign out every other device.
    const others = await db.query("UPDATE devices SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL RETURNING id", [userOf(req).id, userOf(req).deviceId]);
    for (const d of others.rows) hub.revokeDevice(d.id);
    return { ok: true, signedOut: others.rowCount };
  });

  // ---- client devices -------------------------------------------------------
  app.get("/api/devices", { preHandler: requireUser }, async (req) => {
    const r = await db.query("SELECT id, name, platform, created_at, last_seen_at, last_ip FROM devices WHERE user_id=$1 AND revoked_at IS NULL ORDER BY last_seen_at DESC", [userOf(req).id]);
    return r.rows.map((d) => ({ id: d.id, name: d.name, platform: d.platform, createdAt: d.created_at, lastSeenAt: d.last_seen_at, lastIp: d.last_ip, current: d.id === userOf(req).deviceId }));
  });

  app.delete("/api/devices/:id", { preHandler: requireUser }, async (req: any) => {
    const r = await db.query("UPDATE devices SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id", [req.params.id, userOf(req).id]).catch(() => ({ rowCount: 0 }));
    if (!r.rowCount) throw new HttpError(404, "device not found");
    hub.revokeDevice(req.params.id);
    await logEvent(db, { userId: userOf(req).id, deviceId: userOf(req).deviceId, event: "device.revoked", detail: { revoked: req.params.id }, ip: req.ip });
    return { ok: true };
  });

  app.get("/api/logs", { preHandler: requireUser }, async (req) => {
    const r = await db.query(
      `SELECT l.event, l.detail, l.ip, l.created_at, h.name AS host, d.name AS device FROM connection_logs l
       LEFT JOIN hosts h ON h.id=l.host_id LEFT JOIN devices d ON d.id=l.device_id
       WHERE l.user_id=$1 ORDER BY l.created_at DESC LIMIT 100`, [userOf(req).id]);
    return r.rows.map((x) => ({ event: x.event, detail: x.detail, ip: x.ip, at: x.created_at, host: x.host, device: x.device }));
  });

  // ---- hosts (gaming PCs) ---------------------------------------------------
  const newCode = async (hostId: string) => {
    await db.query("DELETE FROM pairing_codes WHERE host_id=$1 OR expires_at < now()", [hostId]);
    for (let i = 0; i < 5; i++) {
      const code = pairingCode();
      const r = await db.query(
        "INSERT INTO pairing_codes (code_hash, host_id, expires_at) VALUES ($1,$2, now() + interval '10 minutes') ON CONFLICT DO NOTHING RETURNING expires_at",
        [sha256(code), hostId]);
      if (r.rowCount) return { pairingCode: code, expiresAt: r.rows[0].expires_at };
    }
    throw new Error("could not allocate pairing code");
  };

  app.post("/api/hosts/register", strict(10, "1 hour"), async (req: any) => {
    const name = str(req.body?.name, 80) ?? "Gaming PC";
    const os = str(req.body?.os, 20) ?? "windows";
    const secret = randomToken();
    const r = await db.query("INSERT INTO hosts (name, os, secret_hash) VALUES ($1,$2,$3) RETURNING id", [name, os, sha256(secret)]);
    return { hostId: r.rows[0].id, hostSecret: secret, ...(await newCode(r.rows[0].id)) };
  });

  app.post("/api/hosts/self/pairing-code", { preHandler: requireHost, ...strict(20, "1 hour") }, async (req) => newCode(req.hostAuth!.id));

  app.get("/api/hosts/self/ice-servers", { preHandler: requireHost }, async (req) => ({ iceServers: iceServers(req.hostAuth!.id) }));

  app.put("/api/hosts/self/library", { preHandler: requireHost }, async (req: any) => {
    const games = req.body?.games;
    if (!Array.isArray(games) || games.length > 20000) throw bad("games array required");
    const hostId = req.hostAuth!.id;
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("DELETE FROM library_games WHERE host_id=$1", [hostId]);
      const valid = games.filter((g: any) => str(g?.id, 300) && str(g?.title, 300));
      for (let i = 0; i < valid.length; i += 500) {
        const chunk = valid.slice(i, i + 500);
        const vals: unknown[] = [];
        const rows = chunk.map((g: any, j: number) => {
          vals.push(hostId, g.id, g.title, str(g.platform, 40) ?? "manual", g.kind === "retro" ? "retro" : "pc", str(g.system, 80) ?? null,
            g.installed !== false, typeof g.artwork === "string" && /^https:\/\//.test(g.artwork) ? g.artwork.slice(0, 500) : null,
            Number.isFinite(g.playtimeMinutes) ? Math.max(0, Math.floor(g.playtimeMinutes)) : 0,
            typeof g.lastPlayed === "string" && !isNaN(Date.parse(g.lastPlayed)) ? g.lastPlayed : null);
          const b = j * 10;
          return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10})`;
        });
        await c.query(`INSERT INTO library_games (host_id, game_id, title, platform, kind, system, installed, artwork, playtime_minutes, last_played)
          VALUES ${rows.join(",")} ON CONFLICT DO NOTHING`, vals);
      }
      await c.query("COMMIT");
      hub.toUser(req.hostAuth!.userId, { type: "library.updated", hostId });
      return { ok: true, count: valid.length };
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });

  app.post("/api/hosts/pair", { preHandler: requireUser, ...strict(10, "10 minutes", (r) => r.user?.id ?? r.ip) }, async (req: any) => {
    const code = String(req.body?.code ?? "").replace(/\D/g, "");
    if (code.length !== 8) throw bad("Enter the 8-digit code shown on your PC");
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const r = await c.query(
        `DELETE FROM pairing_codes WHERE code_hash=$1 AND expires_at > now() RETURNING host_id`, [sha256(code)]);
      if (!r.rowCount) {
        await c.query("ROLLBACK");
        await logEvent(db, { userId: userOf(req).id, event: "pair.failed", ip: req.ip });
        throw new HttpError(400, "Code is wrong or has expired. Run `gamebridge-host pair` for a new one.");
      }
      const hostId = r.rows[0].host_id;
      const h = await c.query("UPDATE hosts SET user_id=$2, paired_at=now() WHERE id=$1 AND revoked_at IS NULL AND (user_id IS NULL OR user_id=$2) RETURNING id, name, os", [hostId, userOf(req).id]);
      if (!h.rowCount) {
        await c.query("ROLLBACK");
        throw new HttpError(409, "This PC is already paired with another account");
      }
      await c.query("COMMIT");
      await logEvent(db, { userId: userOf(req).id, hostId, deviceId: userOf(req).deviceId, event: "host.paired", ip: req.ip });
      hub.hostPaired(hostId, userOf(req).id);
      return { id: h.rows[0].id, name: h.rows[0].name, os: h.rows[0].os, online: hub.isOnline(hostId) };
    } finally {
      c.release();
    }
  });

  app.get("/api/hosts", { preHandler: requireUser }, async (req) => {
    const r = await db.query(
      `SELECT h.id, h.name, h.os, h.last_status, h.paired_at, h.last_seen_at, (SELECT count(*) FROM library_games g WHERE g.host_id=h.id)::int AS games
       FROM hosts h WHERE h.user_id=$1 AND h.revoked_at IS NULL ORDER BY h.paired_at`, [userOf(req).id]);
    return r.rows.map((h) => ({
      id: h.id, name: h.name, os: h.os, pairedAt: h.paired_at, lastSeenAt: h.last_seen_at, games: h.games,
      online: hub.isOnline(h.id), status: hub.hostStatus(h.id) ?? h.last_status,
    }));
  });

  app.patch("/api/hosts/:id", { preHandler: requireUser }, async (req: any) => {
    await ownHost(req, req.params.id);
    const name = str(req.body?.name, 80);
    if (!name) throw bad("name required");
    await db.query("UPDATE hosts SET name=$2 WHERE id=$1", [req.params.id, name]);
    return { ok: true };
  });

  app.delete("/api/hosts/:id", { preHandler: requireUser }, async (req: any) => {
    await ownHost(req, req.params.id);
    await db.query("UPDATE hosts SET revoked_at=now() WHERE id=$1", [req.params.id]);
    hub.revokeHost(req.params.id);
    await logEvent(db, { userId: userOf(req).id, hostId: req.params.id, event: "host.revoked", ip: req.ip });
    return { ok: true };
  });

  app.post("/api/hosts/:id/rescan", { preHandler: requireUser }, async (req: any) => {
    await ownHost(req, req.params.id);
    if (!hub.commandHost(req.params.id, { type: "library.rescan" })) throw new HttpError(409, "Computer is offline");
    return { ok: true };
  });

  app.post("/api/hosts/:id/close-game", { preHandler: requireUser }, async (req: any) => {
    await ownHost(req, req.params.id);
    if (!hub.commandHost(req.params.id, { type: "game.close" })) throw new HttpError(409, "Computer is offline");
    await logEvent(db, { userId: userOf(req).id, hostId: req.params.id, event: "game.close", ip: req.ip });
    return { ok: true };
  });

  // ---- library --------------------------------------------------------------
  app.get("/api/library", { preHandler: requireUser }, async (req) => {
    const r = await db.query(
      `SELECT g.*, h.name AS host_name, (f.game_id IS NOT NULL) AS favorite, p.last_played AS gb_last_played
       FROM library_games g
       JOIN hosts h ON h.id=g.host_id AND h.user_id=$1 AND h.revoked_at IS NULL
       LEFT JOIN favorites f ON f.user_id=$1 AND f.host_id=g.host_id AND f.game_id=g.game_id
       LEFT JOIN play_history p ON p.user_id=$1 AND p.host_id=g.host_id AND p.game_id=g.game_id
       ORDER BY lower(g.title)`, [userOf(req).id]);
    return r.rows.map((g) => {
      const lp = [g.last_played, g.gb_last_played].filter(Boolean).map((d: Date) => d.getTime());
      return {
        hostId: g.host_id, hostName: g.host_name, hostOnline: hub.isOnline(g.host_id), id: g.game_id, title: g.title,
        platform: g.platform, kind: g.kind, system: g.system, installed: g.installed, artwork: g.artwork,
        playtimeMinutes: g.playtime_minutes, lastPlayed: lp.length ? new Date(Math.max(...lp)).toISOString() : null, favorite: g.favorite,
      };
    });
  });

  const favParams = async (req: any) => {
    await ownHost(req, req.params.hostId);
    const gameId = str(req.params.gameId, 300);
    if (!gameId) throw bad("gameId required");
    return gameId;
  };
  app.put("/api/favorites/:hostId/:gameId", { preHandler: requireUser }, async (req: any) => {
    const gameId = await favParams(req);
    await db.query("INSERT INTO favorites (user_id, host_id, game_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [userOf(req).id, req.params.hostId, gameId]);
    return { ok: true };
  });
  app.delete("/api/favorites/:hostId/:gameId", { preHandler: requireUser }, async (req: any) => {
    const gameId = await favParams(req);
    await db.query("DELETE FROM favorites WHERE user_id=$1 AND host_id=$2 AND game_id=$3", [userOf(req).id, req.params.hostId, gameId]);
    return { ok: true };
  });

  // ---- ICE / TURN -----------------------------------------------------------
  const iceServers = (who: string) => {
    const out: { urls: string[]; username?: string; credential?: string }[] = [];
    if (cfg.stunUrls.length) out.push({ urls: cfg.stunUrls });
    if (cfg.turnUrls.length && cfg.turnSecret) out.push({ urls: cfg.turnUrls, ...turnCredentials(cfg.turnSecret, who, cfg.turnTtlSec) });
    return out;
  };
  app.get("/api/ice-servers", { preHandler: requireUser }, async (req) => ({ iceServers: iceServers(userOf(req).id) }));

  // ---- signaling WebSocket --------------------------------------------------
  app.get("/ws", { websocket: true }, (socket, req) => hub.accept(socket as any, req.ip));

  // ---- web client -------------------------------------------------------------
  if (existsSync(cfg.publicDir)) {
    await app.register(fastifyStatic, { root: cfg.publicDir, wildcard: false });
    app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
      if (req.url.startsWith("/api/") || req.url === "/ws") return reply.status(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  }

  // Remove expired codes and abandoned (never paired) hosts.
  const gc = setInterval(() => {
    db.query("DELETE FROM pairing_codes WHERE expires_at < now()").catch(() => {});
    db.query("DELETE FROM hosts WHERE user_id IS NULL AND created_at < now() - interval '7 days'").catch(() => {});
  }, 10 * 60 * 1000);
  gc.unref();
  app.addHook("onClose", async () => { clearInterval(gc); hub.close(); });

  return { app, hub };
}
