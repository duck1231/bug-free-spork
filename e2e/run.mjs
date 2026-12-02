// End-to-end test: real PostgreSQL + server + Go host (ffmpeg-encoded test
// pattern and tone, input written to a log) + Chromium emulating a phone.
//
//   node e2e/run.mjs [--screenshots DIR]
//
// Requires: Go, Node 20+, ffmpeg with libx264/libopus, PostgreSQL binaries, Playwright Chromium.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(join(execFileSync("npm", ["root", "-g"]).toString().trim(), "playwright")); }
const { chromium, devices } = playwright;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shotsArg = process.argv.indexOf("--screenshots");
const SHOTS = shotsArg > 0 ? resolve(process.argv[shotsArg + 1]) : null;
// --allinone: test the single-binary app (embedded SQLite server + host) instead of Node server + host.
// --android: like --allinone, but starts in the APK's bundled PC picker and runs the UI
// with the same GBAndroid bridge (incl. native controller input) the Java shell provides.
const ANDROID = process.argv.includes("--android");
const ALLINONE = ANDROID || process.argv.includes("--allinone");
const APP_ORIGIN = "https://appassets.androidplatform.net";
const tmp = mkdtempSync(join(tmpdir(), "gb-e2e-"));
const procs = [];
let failed = false;
let browser;

const log = (...a) => console.log("[e2e]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function waitFor(what, fn, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(200);
  }
  throw new Error(`timeout: ${what}${last ? ` (${last.message})` : ""}`);
}
function start(name, cmd, args, opts = {}) {
  const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  p.output = "";
  const onData = (d) => { p.output += d; if (process.env.E2E_VERBOSE) process.stdout.write(`[${name}] ${d}`); };
  p.stdout.on("data", onData);
  p.stderr.on("data", onData);
  procs.push(p);
  return p;
}

function pgBin(n) {
  const base = "/usr/lib/postgresql";
  if (existsSync(base)) { const v = readdirSync(base).sort().pop(); if (v && existsSync(join(base, v, "bin", n))) return join(base, v, "bin", n); }
  return n;
}
async function startPostgres() {
  const dir = join(tmp, "pg");
  mkdirSync(dir);
  const port = await freePort();
  const root = process.getuid?.() === 0;
  const run = (bin, args) => root ? execFileSync("runuser", ["-u", "postgres", "--", pgBin(bin), ...args], { stdio: "pipe" }) : execFileSync(pgBin(bin), args, { stdio: "pipe" });
  if (root) execFileSync("chown", ["-R", "postgres", tmp]);
  run("initdb", ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust"]);
  run("pg_ctl", ["-D", join(dir, "data"), "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, "-l", join(dir, "log"), "-w", "start"]);
  procs.push({ kill: () => { try { run("pg_ctl", ["-D", join(dir, "data"), "-m", "immediate", "stop"]); } catch {} } });
  return `postgres://postgres@127.0.0.1:${port}/postgres`;
}

// Mirrors MainActivity.java: serveAsset() + the GBAndroid JavaScript bridge.
async function emulateAndroidShell(ctx, pcBase) {
  const assets = join(ROOT, "android", "build", "assets");
  if (!existsSync(join(assets, "_gb", "picker.html"))) throw new Error("run android/build.sh first");
  const mime = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", webmanifest: "application/manifest+json" };
  await ctx.route(`${APP_ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    let file = path.startsWith("/_gb/") ? join(assets, path.slice(1)) : join(assets, "web", path);
    if (!existsSync(file) || path.endsWith("/")) {
      if (path.startsWith("/_gb/") || /\.[^/]+$/.test(path)) return route.fulfill({ status: 404, body: "not found" });
      file = join(assets, "web", "index.html");
    }
    route.fulfill({ status: 200, contentType: mime[file.split(".").pop()] ?? "application/octet-stream", body: readFileSync(file) });
  });
  await ctx.exposeBinding("__gbNative", async ({ page }, method, id, arg) => {
    const cb = (v) => page.evaluate(([i, val]) => window.gbCallback(i, val), [id, v]);
    if (method === "discover") setTimeout(() => cb([{ name: "Gävle Gaming PC", url: pcBase }]), 300);
    if (method === "health") fetch(arg + "/api/health").then((r) => cb(r.ok), () => cb(false));
  });
  await ctx.addInitScript(() => {
    window.__rumble = [];
    const picker = location.origin === "https://appassets.androidplatform.net";
    window.GBAndroid = {
      server: () => (picker ? "" : location.origin), serverName: () => "",
      connect: (url) => { location.href = url + "/"; },
      rumble: (i, s, w, ms) => window.__rumble.push([i, s, w, ms]),
      choose: () => { location.href = "/_gb/picker.html?auto=0"; },
      health: (id, url) => window.__gbNative("health", id, url),
      discover: (id) => window.__gbNative("discover", id),
    };
  });
}

async function main() {
  log("building client and host…");
  execFileSync("npm", ["run", "build"], { cwd: join(ROOT, "client"), stdio: "pipe" });
  const hostBin = join(tmp, "gamebridge-host");
  let base, port;
  if (ALLINONE) {
    execFileSync("./build-allinone.sh", { cwd: join(ROOT, "host"), stdio: "pipe", env: { ...process.env, GOOS: "linux", GOARCH: "" } });
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
  } else {
    execFileSync("go", ["build", "-o", hostBin, "./cmd/gamebridge-host"], { cwd: join(ROOT, "host"), stdio: "pipe" });
    const dbUrl = await startPostgres();
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    log("starting server on", base);
    start("server", join(ROOT, "server", "node_modules", ".bin", "tsx"), ["src/index.ts"], {
      cwd: join(ROOT, "server"),
      env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATABASE_URL: dbUrl, JWT_SECRET: "e2e-".padEnd(48, "x"), STUN_URLS: "", PUBLIC_DIR: join(ROOT, "client", "dist"), NODE_ENV: "test" },
    });
    await waitFor("server health", async () => (await fetch(`${base}/api/health`)).ok);
  }

  // A "game": a copy of sleep in its own folder, so launching and closing are real processes.
  const gameDir = join(tmp, "games", "TestGame");
  mkdirSync(gameDir, { recursive: true });
  const gameExe = join(gameDir, "testgame");
  copyFileSync(execFileSync("which", ["sleep"]).toString().trim(), gameExe);
  execFileSync("chmod", ["+x", gameExe]);
  const romDir = join(tmp, "roms");
  mkdirSync(romDir);
  writeFileSync(join(romDir, "Homebrew Quest (World).gba"), "not a real rom");
  const inputLog = join(tmp, "input.log");
  const cfgPath = join(tmp, "host.json");
  writeFileSync(cfgPath, JSON.stringify({
    name: "Gävle Gaming PC",
    capture: { video: "test", audio: "test", encoder: "libx264" },
    input: "log", inputLog,
    manualGames: [{ title: "Test Game", exe: gameExe, args: ["600"] }],
    emulators: [{ id: "mgba", exe: gameExe, romDirs: [romDir] }],
    steamPath: join(tmp, "nosteam"), epicManifestDir: join(tmp, "noepic"),
  }));

  let host, code;
  if (ALLINONE) {
    log("starting all-in-one app on", base);
    host = start("gamebridge", join(ROOT, "host", "bin", "gamebridge"), [], {
      env: { ...process.env, GAMEBRIDGE_DATA: join(tmp, "data"), GAMEBRIDGE_HOST_CONFIG: cfgPath, GAMEBRIDGE_PORT: String(port) },
    });
    code = await waitFor("pairing code", () => /PARKOPPLINGSKOD:\s+(\d{4}) (\d{4})/.exec(host.output));
    await waitFor("server health", async () => (await fetch(`${base}/api/health`)).ok);
  } else {
    log("pairing host…");
    const pairOut = execFileSync(hostBin, ["-config", cfgPath, "pair", "-server", base, "-no-qr"]).toString();
    code = /Pairing code: (\d{4}) (\d{4})/.exec(pairOut);
    if (!code) throw new Error(`no pairing code in: ${pairOut}`);
    host = start("host", hostBin, ["-config", cfgPath, "run"]);
  }

  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--disable-features=WebRtcHideLocalIpsWithMdns", "--allow-running-insecure-content"] });
  const ctx = await browser.newContext({ ...devices["Pixel 7 landscape"] });
  const ui = base;
  if (ANDROID) await emulateAndroidShell(ctx, base);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { log("PAGE ERROR", e.message); failed = true; });
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") log("console:", m.text()); });
  globalThis.__page = page;
  const shot = async (name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); } };

  if (ANDROID) {
    log("android: picker discovers the PC and connects…");
    await page.goto(`${APP_ORIGIN}/_gb/picker.html?auto=1`);
    await page.getByRole("button", { name: "Create an account" }).waitFor();
    if (!(await page.getByText("Connected to").innerText()).includes(new URL(base).host)) throw new Error("picker did not connect to the PC");
    if (new URL(page.url()).origin !== base) throw new Error(`expected the PC's UI, got ${page.url()}`);
  }
  log("registering account…");
  await page.goto(`${ui}/#/pair?code=${code[1]}${code[2]}`);
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Email").fill("player@example.com");
  await page.getByLabel("Password").fill("a very long password");
  await page.getByRole("button", { name: "Create account" }).click();

  log("pairing via QR link (code prefilled)…");
  await page.getByRole("button", { name: "Pair computer" }).click();
  await page.getByText("Gävle Gaming PC").first().waitFor();
  await waitFor("host online", () => page.locator(".pc .dot.on").count());
  await waitFor("library synced", async () => (await page.locator(".pc").first().innerText()).includes("2 games"));
  await shot("1-computers");

  await page.goto(`${ui}/#/home`);
  await page.getByRole("heading", { name: /Hi/ }).waitFor();
  await shot("2-home");

  log("retro section…");
  await page.goto(`${ui}/#/retro`);
  await page.locator(".game .title", { hasText: "Homebrew Quest" }).waitFor();
  await page.getByRole("heading", { name: "Game Boy / GBA" }).waitFor();

  log("enabling stats overlay, opening game…");
  await page.goto(`${ui}/#/settings`);
  await page.getByText("Show performance overlay").click();
  await page.goto(`${ui}/#/games`);
  await page.getByPlaceholder("Search games").fill("test");
  await page.locator("a.game", { hasText: "Test Game" }).click();
  await page.getByRole("button", { name: "Favorite" }).click();
  await page.getByRole("button", { name: "Favorited" }).waitFor();
  await shot("3-game");
  await page.getByRole("button", { name: "Play" }).click();

  log("waiting for video frames…");
  const vinfo = await waitFor("decoded video", () => page.evaluate(() => {
    const v = document.querySelector(".stream video");
    return v && v.videoWidth > 0 && v.currentTime > 0.5 ? { w: v.videoWidth, h: v.videoHeight, t: v.currentTime } : null;
  }), 45000);
  log("video playing:", vinfo);
  await waitFor("game launched on host", () => host.output.includes("launched Test Game"));
  await waitFor("stats overlay", async () => /fps/.test(await page.locator(".stream .stats").innerText()) && /Network/.test(await page.locator(".stream .stats").innerText()));
  const stats = await page.locator(".stream .stats").innerText();
  log("stats:\n" + stats);
  const audio = await page.evaluate(() => document.querySelector(".stream video").srcObject.getAudioTracks().length);
  if (audio !== 1) throw new Error("no audio track");
  await sleep(1500);
  await shot("4-stream");

  log("touch controller: tapping A…");
  const a = page.locator('.tc[data-ctl="a"]');
  const box = await a.boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  const readLog = () => (existsSync(inputLog) ? readFileSync(inputLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  await waitFor("gamepad A in host input log", () => readLog().some((e) => e.type === "gamepad" && e.buttons === 1 && e.xusb.Buttons === 0x1000));

  log("keyboard: pressing W…");
  await page.keyboard.press("w");
  await waitFor("KeyW in host input log", () => readLog().some((e) => e.type === "key" && e.code === "KeyW" && e.down) && readLog().some((e) => e.type === "key" && e.code === "KeyW" && !e.down));

  if (ANDROID) {
    log("android: native controller (A + left stick) via the shell bridge…");
    await page.evaluate(() => window.__gbPad(0, "Xbox Wireless Controller (Vendor: 045e Product: 0b13)", 1, [0.9, 0, 0, 0], 0, 1));
    await waitFor("native pad A + stick + RT in host input log", () => readLog().some((e) => e.type === "gamepad" && (e.buttons & 1) && e.xusb.Buttons & 0x1000 && e.xusb.ThumbLX > 20000 && e.xusb.RightTrigger === 255));
    await page.evaluate(() => window.__gbPad(0, "Xbox Wireless Controller (Vendor: 045e Product: 0b13)", 0, [0, 0, 0, 0], 0, 0));
  }

  log("changing quality to 720p mid-stream…");
  await page.locator(".menu-btn").click();
  await shot("5-menu");
  await page.locator(".sheet .segmented button", { hasText: "720p" }).click();
  await page.locator(".sheet .icon-btn").click();
  await waitFor("720p frames", () => page.evaluate(() => document.querySelector(".stream video").videoWidth === 1280), 30000);
  if (!host.output.includes("1280x720")) throw new Error("host did not restart encoder at 720p");

  log("closing the game from the stream menu…");
  page.once("dialog", (d) => d.accept());
  await page.locator(".menu-btn").click();
  await page.getByRole("button", { name: "Close game on PC" }).click();
  await waitFor("game closed", () => /closed game \(\d+ processes/.test(host.output) && !/closed game \(0 processes/.test(host.output));

  log("disconnecting…");
  await page.locator(".menu-btn").click();
  await page.getByRole("button", { name: /Disconnect/ }).click();
  await waitFor("session ended on host", () => host.output.includes("ended: ended by client") || host.output.includes("ended: client disconnected"));

  log("revoking the computer from profile/computers…");
  await page.goto(`${ui}/#/computers`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove" }).click();
  await waitFor("host kicked", () => host.output.includes("credentials rejected") || host.output.includes("disconnected"));

  await browser.close();
  if (failed) throw new Error("page errors occurred");
  log("ALL E2E CHECKS PASSED");
}

main().catch(async (e) => {
  console.error("[e2e] FAILED:", e);
  await globalThis.__page?.screenshot({ path: join(tmpdir(), "e2e-fail.png") }).catch(() => {});
  for (const p of procs) if (p.output) console.error(`---- ${p.spawnargs?.[0]} output (tail) ----\n${p.output.slice(-3000)}`);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close().catch(() => {});
  for (const p of procs.reverse()) try { p.kill(); } catch {}
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
});
