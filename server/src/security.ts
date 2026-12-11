import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scryptAsync(pw: string, salt: Buffer, len: number, o: typeof SCRYPT): Promise<Buffer> {
  return new Promise((res, rej) => scrypt(pw, salt, len, o, (e, k) => (e ? rej(e) : res(k))));
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scryptAsync(pw, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(key, expected);
}

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 8-digit numeric pairing code (easy to type on a TV remote or phone). */
export const pairingCode = (): string => String(randomInt(0, 100_000_000)).padStart(8, "0");

export interface AccessClaims {
  sub: string; // user id
  did: string; // device id
}

export async function signAccess(secret: string, c: AccessClaims, ttlSec: number): Promise<string> {
  return new SignJWT({ did: c.did })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.sub)
    .setIssuedAt()
    .setIssuer("gamebridge")
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSec)
    .sign(new TextEncoder().encode(secret));
}

export async function verifyAccess(secret: string, token: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { issuer: "gamebridge", algorithms: ["HS256"] });
  if (typeof payload.sub !== "string" || typeof payload.did !== "string") throw new Error("bad token");
  return { sub: payload.sub, did: payload.did };
}

/** Time-limited TURN credentials (coturn `use-auth-secret` / TURN REST API). */
export function turnCredentials(secret: string, userId: string, ttlSec: number): { username: string; credential: string } {
  const username = `${Math.floor(Date.now() / 1000) + ttlSec}:${userId}`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential };
}

export function validEmail(e: unknown): e is string {
  return typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

export function validPassword(p: unknown): p is string {
  return typeof p === "string" && p.length >= 10 && p.length <= 200;
}
