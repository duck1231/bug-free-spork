import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import WebSocket from "ws";
import { api, makeApp } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof makeApp>>;

function wsConnect(base: string, auth: object): Promise<{ ws: WebSocket; msgs: any[]; next: (type: string, ms?: number) => Promise<any> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const msgs: any[] = [];
    const waiters: { type: string; res: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      const i = waiters.findIndex((w) => w.type === m.type);
      if (i >= 0) waiters.splice(i, 1)[0].res(m);
      else msgs.push(m);
    });
    const next = (type: string, ms = 3000) =>
      new Promise<any>((res, rej) => {
        const i = msgs.findIndex((m) => m.type === type);
        if (i >= 0) return res(msgs.splice(i, 1)[0]);
        const t = setTimeout(() => rej(new Error(`timeout waiting for ${type}; got ${JSON.stringify(msgs)}`)), ms);
        waiters.push({ type, res: (m) => { clearTimeout(t); res(m); } });
      });
    ws.on("open", () => { ws.send(JSON.stringify({ type: "auth", ...auth })); resolve({ ws, msgs, next }); });
    ws.on("error", reject);
  });
}

describe("GameBridge server", () => {
  let c: Ctx;
  let googleKey: CryptoKey;
  before(async () => {
    const kp = await generateKeyPair("RS256");
    googleKey = kp.privateKey as CryptoKey;
    const jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256" };
    c = await makeApp(
      { GOOGLE_CLIENT_ID: "gb-client", TURN_URLS: "turn:turn.example.com:3478", TURN_SECRET: "s3cret" },
      { oidcKeys: { google: createLocalJWKSet({ keys: [jwk] }) } },
    );
  });
  after(async () => c?.close());

  let alice: any;
  it("registers, rejects duplicates and weak passwords", async () => {
    const r = await api(c.base, "POST", "/api/auth/register", { email: "Alice@Example.com", password: "correct horse battery", deviceName: "Pixel 9 Pro XL", platform: "android" });
    assert.equal(r.status, 200);
    assert.ok(r.body.accessToken && r.body.refreshToken);
    alice = r.body;
    assert.equal((await api(c.base, "POST", "/api/auth/register", { email: "alice@example.com", password: "another long pw" })).status, 409);
    assert.equal((await api(c.base, "POST", "/api/auth/register", { email: "b@example.com", password: "short" })).status, 400);
  });

  it("logs in, refreshes with rotation, rejects replayed refresh tokens", async () => {
    assert.equal((await api(c.base, "POST", "/api/auth/login", { email: "alice@example.com", password: "wrong password!" })).status, 401);
    const login = await api(c.base, "POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery", deviceName: "Laptop" });
    assert.equal(login.status, 200);
    const r1 = await api(c.base, "POST", "/api/auth/refresh", { refreshToken: login.body.refreshToken });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.body.refreshToken, login.body.refreshToken);
    assert.equal((await api(c.base, "POST", "/api/auth/refresh", { refreshToken: login.body.refreshToken })).status, 401);
    const me = await api(c.base, "GET", "/api/me", undefined, `Bearer ${r1.body.accessToken}`);
    assert.equal(me.body.email, "alice@example.com");
  });

  it("lists and revokes devices; revoked access tokens stop working immediately", async () => {
    const login = await api(c.base, "POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery", deviceName: "Old tablet" });
    const devs = await api(c.base, "GET", "/api/devices", undefined, `Bearer ${alice.accessToken}`);
    const tablet = devs.body.find((d: any) => d.name === "Old tablet");
    assert.ok(tablet);
    assert.equal((await api(c.base, "DELETE", `/api/devices/${tablet.id}`, undefined, `Bearer ${alice.accessToken}`)).status, 200);
    assert.equal((await api(c.base, "GET", "/api/me", undefined, `Bearer ${login.body.accessToken}`)).status, 401);
    assert.equal((await api(c.base, "POST", "/api/auth/refresh", { refreshToken: login.body.refreshToken })).status, 401);
  });

  it("signs in with a Google ID token and links by verified email", async () => {
    const mk = (claims: object) => new SignJWT({ email: "alice@example.com", email_verified: true, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer("https://accounts.google.com").setAudience("gb-client")
      .setSubject("google-sub-1").setIssuedAt().setExpirationTime("5m").sign(googleKey);
    const r = await api(c.base, "POST", "/api/auth/oidc", { provider: "google", idToken: await mk({}) });
    assert.equal(r.status, 200);
    const me = await api(c.base, "GET", "/api/me", undefined, `Bearer ${r.body.accessToken}`);
    assert.equal(me.body.id, (await api(c.base, "GET", "/api/me", undefined, `Bearer ${alice.accessToken}`)).body.id);
    assert.deepEqual(me.body.providers, ["google"]);
    const wrongAud = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer("https://accounts.google.com")
      .setAudience("someone-else").setSubject("x").setExpirationTime("5m").sign(googleKey);
    assert.equal((await api(c.base, "POST", "/api/auth/oidc", { provider: "google", idToken: wrongAud })).status, 401);
    assert.equal((await api(c.base, "POST", "/api/auth/oidc", { provider: "apple", idToken: "x" })).status, 400);
  });

  let host: any;
  it("registers a host, pairs it with a one-time code and syncs its library", async () => {
    const reg = await api(c.base, "POST", "/api/hosts/register", { name: "Gävle-PC", os: "windows" });
    assert.equal(reg.status, 200);
    assert.match(reg.body.pairingCode, /^\d{8}$/);
    host = reg.body;
    const hostAuth = `Host ${host.hostId}:${host.hostSecret}`;
    assert.equal((await api(c.base, "PUT", "/api/hosts/self/library", { games: [] }, `Host ${host.hostId}:wrong`)).status, 401);

    assert.equal((await api(c.base, "POST", "/api/hosts/pair", { code: "00000000" }, `Bearer ${alice.accessToken}`)).status, 400);
    const pair = await api(c.base, "POST", "/api/hosts/pair", { code: host.pairingCode.slice(0, 4) + " " + host.pairingCode.slice(4) }, `Bearer ${alice.accessToken}`);
    assert.equal(pair.status, 200);
    assert.equal(pair.body.name, "Gävle-PC");
    // Codes are single use.
    assert.equal((await api(c.base, "POST", "/api/hosts/pair", { code: host.pairingCode }, `Bearer ${alice.accessToken}`)).status, 400);

    const sync = await api(c.base, "PUT", "/api/hosts/self/library", { games: [
      { id: "steam:570", title: "Dota 2", platform: "steam", kind: "pc", installed: true, artwork: "https://cdn.example/570.jpg", playtimeMinutes: 4321, lastPlayed: "2026-11-01T10:00:00Z" },
      { id: "rom:mgba:abc", title: "Metroid Fusion", platform: "mgba", kind: "retro", system: "Game Boy / GBA", artwork: "javascript:alert(1)" },
      { title: "missing id" },
    ] }, hostAuth);
    assert.equal(sync.body.count, 2);
    const lib = await api(c.base, "GET", "/api/library", undefined, `Bearer ${alice.accessToken}`);
    assert.equal(lib.body.length, 2);
    const fusion = lib.body.find((g: any) => g.id === "rom:mgba:abc");
    assert.equal(fusion.artwork, null, "non-https artwork must be dropped");
    assert.equal(fusion.kind, "retro");

    assert.equal((await api(c.base, "PUT", `/api/favorites/${host.hostId}/${encodeURIComponent("steam:570")}`, undefined, `Bearer ${alice.accessToken}`)).status, 200);
    const lib2 = await api(c.base, "GET", "/api/library", undefined, `Bearer ${alice.accessToken}`);
    assert.equal(lib2.body.find((g: any) => g.id === "steam:570").favorite, true);
  });

  it("does not let another user see, pair or control someone else's PC", async () => {
    const bob = (await api(c.base, "POST", "/api/auth/register", { email: "bob@example.com", password: "bobs long password" })).body;
    assert.deepEqual((await api(c.base, "GET", "/api/library", undefined, `Bearer ${bob.accessToken}`)).body, []);
    assert.equal((await api(c.base, "DELETE", `/api/hosts/${host.hostId}`, undefined, `Bearer ${bob.accessToken}`)).status, 404);
    const code = (await api(c.base, "POST", "/api/hosts/self/pairing-code", {}, `Host ${host.hostId}:${host.hostSecret}`)).body.pairingCode;
    assert.equal((await api(c.base, "POST", "/api/hosts/pair", { code }, `Bearer ${bob.accessToken}`)).status, 409);

    const hostWs = await wsConnect(c.base, { hostId: host.hostId, secret: host.hostSecret });
    await hostWs.next("auth.ok");
    const bobWs = await wsConnect(c.base, { token: bob.accessToken });
    await bobWs.next("auth.ok");
    bobWs.ws.send(JSON.stringify({ type: "session.start", hostId: host.hostId, requestId: 1 }));
    const err = await bobWs.next("session.error");
    assert.equal(err.reason, "forbidden");
    hostWs.ws.close();
    bobWs.ws.close();
  });

  it("relays signaling between the owner's client and host and logs the session", async () => {
    const hostWs = await wsConnect(c.base, { hostId: host.hostId, secret: host.hostSecret });
    await hostWs.next("auth.ok");
    hostWs.ws.send(JSON.stringify({ type: "status", status: { encoder: "h264_amf" } }));
    const cli = await wsConnect(c.base, { token: alice.accessToken });
    await cli.next("auth.ok");
    const st = await cli.next("host.status");
    assert.equal(st.online, true);

    cli.ws.send(JSON.stringify({ type: "session.start", hostId: host.hostId, gameId: "steam:570", quality: { width: 1920, height: 1080, fps: 60 }, requestId: 7 }));
    const created = await cli.next("session.created");
    const req = await hostWs.next("session.request");
    assert.equal(req.sessionId, created.sessionId);
    assert.equal(req.gameId, "steam:570");
    assert.equal(req.quality.fps, 60);

    cli.ws.send(JSON.stringify({ type: "signal", sessionId: created.sessionId, data: { sdp: { type: "offer", sdp: "v=0..." } } }));
    assert.equal((await hostWs.next("signal")).data.sdp.type, "offer");
    hostWs.ws.send(JSON.stringify({ type: "signal", sessionId: created.sessionId, data: { sdp: { type: "answer", sdp: "v=0..." } } }));
    assert.equal((await cli.next("signal")).data.sdp.type, "answer");

    // Host going offline ends the session for the client.
    hostWs.ws.close();
    const end = await cli.next("session.end");
    assert.equal(end.reason, "host went offline");
    assert.equal((await cli.next("host.status")).online, false);
    cli.ws.close();

    const lib = await api(c.base, "GET", "/api/library", undefined, `Bearer ${alice.accessToken}`);
    assert.ok(lib.body.find((g: any) => g.id === "steam:570").lastPlayed > "2026-11-02", "play history updates last played");
    const logs = await api(c.base, "GET", "/api/logs", undefined, `Bearer ${alice.accessToken}`);
    const events = logs.body.map((l: any) => l.event);
    for (const e of ["login", "host.paired", "session.start", "session.end", "device.revoked"]) assert.ok(events.includes(e), `missing log ${e}`);
  });

  it("issues STUN + time-limited TURN credentials", async () => {
    const r = await api(c.base, "GET", "/api/ice-servers", undefined, `Bearer ${alice.accessToken}`);
    const turn = r.body.iceServers.find((s: any) => s.urls[0].startsWith("turn:"));
    assert.ok(turn.username.includes(":") && turn.credential.length > 10);
    const hr = await api(c.base, "GET", "/api/hosts/self/ice-servers", undefined, `Host ${host.hostId}:${host.hostSecret}`);
    assert.equal(hr.body.iceServers.length, 2);
  });

  it("revoking a host kicks it and blocks its credentials", async () => {
    const hostWs = await wsConnect(c.base, { hostId: host.hostId, secret: host.hostSecret });
    await hostWs.next("auth.ok");
    const closed = new Promise<number>((r) => hostWs.ws.on("close", (code) => r(code)));
    assert.equal((await api(c.base, "DELETE", `/api/hosts/${host.hostId}`, undefined, `Bearer ${alice.accessToken}`)).status, 200);
    assert.equal(await closed, 4403);
    assert.equal((await api(c.base, "GET", "/api/hosts/self/ice-servers", undefined, `Host ${host.hostId}:${host.hostSecret}`)).status, 401);
    assert.deepEqual((await api(c.base, "GET", "/api/hosts", undefined, `Bearer ${alice.accessToken}`)).body, []);
  });

  it("syncs settings across devices", async () => {
    const s = { stream: { resolution: "1080p", fps: 60 }, touch: { opacity: 0.6 } };
    assert.equal((await api(c.base, "PUT", "/api/me/settings", s, `Bearer ${alice.accessToken}`)).status, 200);
    assert.deepEqual((await api(c.base, "GET", "/api/me", undefined, `Bearer ${alice.accessToken}`)).body.settings, s);
  });
});
