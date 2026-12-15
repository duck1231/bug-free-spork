import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import type { Config } from "./config.js";
import { type Db, logEvent } from "./db.js";
import { safeEqual, sha256, verifyAccess } from "./security.js";

/**
 * In-memory signaling hub. Relays WebRTC offers/answers/ICE candidates between
 * a user's client devices and the hosts they own. Media never passes through
 * here. A multi-instance deployment needs a shared bus (e.g. Redis pub/sub).
 */

interface ClientConn { ws: WebSocket; userId: string; deviceId: string; ip: string }
interface HostConn { ws: WebSocket; hostId: string; userId: string | null; status: Record<string, unknown> }
interface Session { id: string; hostId: string; userId: string; deviceId: string; client: ClientConn; gameId?: string; createdAt: number }

const MAX_MSG = 64 * 1024;

export class Hub {
  private hosts = new Map<string, HostConn>();
  private clients = new Set<ClientConn>();
  private sessions = new Map<string, Session>();

  constructor(private db: Db, private cfg: Config) {}

  isOnline(hostId: string): boolean { return this.hosts.has(hostId); }
  hostStatus(hostId: string): Record<string, unknown> | undefined { return this.hosts.get(hostId)?.status; }

  /** Accept a new socket; it must authenticate with its first message. */
  accept(ws: WebSocket, ip: string): void {
    let authed = false;
    const timer = setTimeout(() => { if (!authed) ws.close(4401, "auth timeout"); }, 10_000);
    ws.on("message", async (raw: Buffer, isBinary: boolean) => {
      if (authed || isBinary) return;
      authed = true;
      clearTimeout(timer);
      try {
        if (raw.length > MAX_MSG) throw new Error("too large");
        const m = JSON.parse(raw.toString());
        if (m.type !== "auth") throw new Error("expected auth");
        if (typeof m.token === "string") await this.authClient(ws, m.token, ip);
        else if (typeof m.hostId === "string" && typeof m.secret === "string") await this.authHost(ws, m.hostId, m.secret, ip);
        else throw new Error("bad auth");
      } catch (e) {
        ws.send(JSON.stringify({ type: "auth.error", reason: "unauthorized" }));
        ws.close(4401, "unauthorized");
      }
    });
  }

  private async authClient(ws: WebSocket, token: string, ip: string): Promise<void> {
    const claims = await verifyAccess(this.cfg.jwtSecret, token);
    const r = await this.db.query("SELECT 1 FROM devices WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL", [claims.did, claims.sub]);
    if (!r.rowCount) throw new Error("revoked");
    const c: ClientConn = { ws, userId: claims.sub, deviceId: claims.did, ip };
    this.clients.add(c);
    ws.removeAllListeners("message");
    ws.on("message", (raw: Buffer) => this.onClientMessage(c, raw).catch(() => {}));
    ws.on("close", () => {
      this.clients.delete(c);
      for (const s of this.sessions.values()) if (s.client === c) this.endSession(s.id, "client disconnected", "client");
    });
    this.send(ws, { type: "auth.ok", userId: c.userId, deviceId: c.deviceId });
    // Send current online state of this user's hosts.
    for (const h of this.hosts.values()) if (h.userId === c.userId) this.send(ws, { type: "host.status", hostId: h.hostId, online: true, status: h.status });
  }

  private async authHost(ws: WebSocket, hostId: string, secret: string, ip: string): Promise<void> {
    const r = await this.db.query("SELECT user_id, secret_hash FROM hosts WHERE id=$1 AND revoked_at IS NULL", [hostId]).catch(() => ({ rows: [] as any[] }));
    const row = r.rows[0];
    if (!row || !safeEqual(sha256(secret), row.secret_hash)) throw new Error("bad host credentials");
    const prev = this.hosts.get(hostId);
    if (prev) prev.ws.close(4409, "replaced");
    const h: HostConn = { ws, hostId, userId: row.user_id, status: {} };
    this.hosts.set(hostId, h);
    await this.db.query("UPDATE hosts SET last_seen_at=now() WHERE id=$1", [hostId]);
    ws.removeAllListeners("message");
    ws.on("message", (raw: Buffer) => this.onHostMessage(h, raw).catch(() => {}));
    ws.on("close", () => {
      if (this.hosts.get(hostId) !== h) return;
      this.hosts.delete(hostId);
      for (const s of this.sessions.values()) if (s.hostId === hostId) this.endSession(s.id, "host went offline", "host");
      this.toUser(h.userId, { type: "host.status", hostId, online: false });
      this.db.query("UPDATE hosts SET last_seen_at=now() WHERE id=$1", [hostId]).catch(() => {});
    });
    this.send(ws, { type: "auth.ok" });
    if (h.userId) logEvent(this.db, { userId: h.userId, hostId, event: "host.online", ip }).catch(() => {});
    this.toUser(h.userId, { type: "host.status", hostId, online: true, status: h.status });
  }

  private parse(raw: Buffer): any | null {
    if (raw.length > MAX_MSG) return null;
    try { return JSON.parse(raw.toString()); } catch { return null; }
  }

  private async onClientMessage(c: ClientConn, raw: Buffer): Promise<void> {
    const m = this.parse(raw);
    if (!m || typeof m.type !== "string") return;
    switch (m.type) {
      case "ping":
        return this.send(c.ws, { type: "pong" });
      case "session.start": {
        const hostId = String(m.hostId ?? "");
        const host = this.hosts.get(hostId);
        // Authorization: the host must belong to this user. Never relay to someone else's PC.
        if (!host || host.userId !== c.userId) {
          return this.send(c.ws, { type: "session.error", requestId: m.requestId, reason: host ? "forbidden" : "host offline" });
        }
        const s: Session = {
          id: randomUUID(), hostId, userId: c.userId, deviceId: c.deviceId, client: c,
          gameId: typeof m.gameId === "string" ? m.gameId.slice(0, 200) : undefined, createdAt: Date.now(),
        };
        this.sessions.set(s.id, s);
        this.send(c.ws, { type: "session.created", requestId: m.requestId, sessionId: s.id });
        this.send(host.ws, {
          type: "session.request", sessionId: s.id, userId: c.userId, deviceId: c.deviceId,
          gameId: s.gameId, quality: typeof m.quality === "object" ? m.quality : undefined,
        });
        await logEvent(this.db, { userId: c.userId, hostId, deviceId: c.deviceId, event: "session.start", detail: { gameId: s.gameId }, ip: c.ip });
        if (s.gameId) {
          await this.db.query(
            `INSERT INTO play_history (user_id, host_id, game_id) VALUES ($1,$2,$3)
             ON CONFLICT (user_id, host_id, game_id) DO UPDATE SET last_played=now(), sessions=play_history.sessions+1`,
            [c.userId, hostId, s.gameId],
          );
        }
        return;
      }
      case "signal": {
        const s = this.sessions.get(String(m.sessionId));
        if (!s || s.client !== c) return;
        const host = this.hosts.get(s.hostId);
        if (host) this.send(host.ws, { type: "signal", sessionId: s.id, data: m.data });
        return;
      }
      case "session.end": {
        const s = this.sessions.get(String(m.sessionId));
        if (s && s.client === c) this.endSession(s.id, "ended by client", "client");
        return;
      }
    }
  }

  private async onHostMessage(h: HostConn, raw: Buffer): Promise<void> {
    const m = this.parse(raw);
    if (!m || typeof m.type !== "string") return;
    switch (m.type) {
      case "ping":
        return this.send(h.ws, { type: "pong" });
      case "status":
        h.status = typeof m.status === "object" && m.status ? m.status : {};
        await this.db.query("UPDATE hosts SET last_status=$2, last_seen_at=now() WHERE id=$1", [h.hostId, JSON.stringify(h.status)]);
        return this.toUser(h.userId, { type: "host.status", hostId: h.hostId, online: true, status: h.status });
      case "signal":
      case "session.ready":
      case "session.event": {
        const s = this.sessions.get(String(m.sessionId));
        if (!s || s.hostId !== h.hostId) return;
        return this.send(s.client.ws, { type: m.type, sessionId: s.id, data: m.data });
      }
      case "session.end": {
        const s = this.sessions.get(String(m.sessionId));
        if (s && s.hostId === h.hostId) this.endSession(s.id, String(m.reason ?? "ended by host"), "host");
        return;
      }
    }
  }

  private endSession(id: string, reason: string, by: "client" | "host" | "server"): void {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    if (by !== "client") this.send(s.client.ws, { type: "session.end", sessionId: id, reason });
    const host = this.hosts.get(s.hostId);
    if (host && by !== "host") this.send(host.ws, { type: "session.end", sessionId: id, reason });
    logEvent(this.db, {
      userId: s.userId, hostId: s.hostId, deviceId: s.deviceId, event: "session.end",
      detail: { reason, seconds: Math.round((Date.now() - s.createdAt) / 1000) },
    }).catch(() => {});
  }

  /** Called after a host is paired so it can sync immediately. */
  hostPaired(hostId: string, userId: string): void {
    const h = this.hosts.get(hostId);
    if (!h) return;
    h.userId = userId;
    this.send(h.ws, { type: "paired" });
    this.toUser(userId, { type: "host.status", hostId, online: true, status: h.status });
  }

  /** Send a command to a host (rescan, close game). Returns false if offline. */
  commandHost(hostId: string, msg: Record<string, unknown>): boolean {
    const h = this.hosts.get(hostId);
    if (!h) return false;
    this.send(h.ws, msg);
    return true;
  }

  revokeDevice(deviceId: string): void {
    for (const c of this.clients) if (c.deviceId === deviceId) c.ws.close(4403, "device revoked");
  }

  revokeHost(hostId: string): void {
    this.hosts.get(hostId)?.ws.close(4403, "host revoked");
  }

  toUser(userId: string | null, msg: Record<string, unknown>): void {
    if (!userId) return;
    for (const c of this.clients) if (c.userId === userId) this.send(c.ws, msg);
  }

  private send(ws: WebSocket, msg: Record<string, unknown>): void {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  close(): void {
    for (const h of this.hosts.values()) h.ws.close(1001);
    for (const c of this.clients) c.ws.close(1001);
  }
}
