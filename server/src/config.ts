export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  jwtSecret: string;
  accessTtlSec: number;
  refreshTtlDays: number;
  stunUrls: string[];
  turnUrls: string[];
  turnSecret: string;
  turnTtlSec: number;
  googleClientId: string;
  appleClientId: string;
  publicDir: string;
  trustProxy: boolean;
  rateLimit: boolean;
}

const list = (v: string | undefined, def: string[]): string[] =>
  v === undefined ? def : v.split(",").map((s) => s.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const jwtSecret = env.JWT_SECRET ?? "";
  if (jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be set to at least 32 random characters");
  }
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? "0.0.0.0",
    databaseUrl: env.DATABASE_URL ?? "postgres://localhost/gamebridge",
    jwtSecret,
    accessTtlSec: Number(env.ACCESS_TTL_SEC ?? 900),
    refreshTtlDays: Number(env.REFRESH_TTL_DAYS ?? 60),
    stunUrls: list(env.STUN_URLS, ["stun:stun.l.google.com:19302"]),
    turnUrls: list(env.TURN_URLS, []),
    turnSecret: env.TURN_SECRET ?? "",
    turnTtlSec: Number(env.TURN_TTL_SEC ?? 12 * 3600),
    googleClientId: env.GOOGLE_CLIENT_ID ?? "",
    appleClientId: env.APPLE_CLIENT_ID ?? "",
    publicDir: env.PUBLIC_DIR ?? new URL("../../client/dist", import.meta.url).pathname,
    trustProxy: env.TRUST_PROXY === "1",
    rateLimit: env.RATE_LIMIT !== "0",
  };
}
