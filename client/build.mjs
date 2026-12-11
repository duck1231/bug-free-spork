import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const watch = process.argv.includes("--watch");
mkdirSync("dist", { recursive: true });
cpSync("public", "dist", { recursive: true });
const version = Date.now().toString(36);
// Stamp the service worker so clients pick up new builds.
writeFileSync("dist/sw.js", readFileSync("public/sw.js", "utf8").replace("__VERSION__", version));

const opts = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  minify: !watch,
  sourcemap: true,
  target: ["chrome100", "safari15", "firefox100"],
  outfile: "dist/app.js",
};
if (watch) {
  const ctx = await context(opts);
  await ctx.watch();
  console.log("watching…");
} else {
  await build(opts);
  console.log("built dist/");
}
