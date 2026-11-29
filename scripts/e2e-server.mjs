// One mock-mode server for the Playwright e2e tests (playwright.config.ts
// starts one per worker, on ports 3101, 3102, ...). Each is its own Node
// process, so each has its own in-memory database, simulated charger and
// panel log (src/lib/mock/ keeps them on the process's globalThis): the
// workers can't see each other's state.
//
// Uses `next start` on a production build of mock mode instead of `next dev`:
// one build (~30 s) shared by every server, no on-demand compiling, and a
// fraction of a dev server's memory. With --build it first rebuilds
// .next-mock (Next 16 keeps `next dev`'s files in .next-mock/dev, so this
// doesn't disturb a running `npm run dev:mock`) -- but only when a source
// file is newer than the last build, or E2E_FORCE_BUILD=1.
//
//   node scripts/e2e-server.mjs --port 3101 [--build]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const env = { ...process.env, MOCK_MODE: "1" };

const args = process.argv.slice(2);
const port = args[args.indexOf("--port") + 1];
if (!port || !/^\d+$/.test(port)) throw new Error("usage: e2e-server.mjs --port <port> [--build]");

const BUILD_ID = path.join(projectDir, ".next-mock", "BUILD_ID");
const SOURCES = ["src", "public", "drizzle", "next.config.ts", "package.json", "postcss.config.mjs", "tsconfig.json"];

function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const stat = statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of readdirSync(target)) newest = Math.max(newest, newestMtime(path.join(target, entry)));
  return newest;
}

function buildIsStale() {
  if (process.env.E2E_FORCE_BUILD === "1" || !existsSync(BUILD_ID)) return true;
  const built = statSync(BUILD_ID).mtimeMs;
  return SOURCES.some((s) => newestMtime(path.join(projectDir, s)) > built);
}

if (args.includes("--build")) {
  if (buildIsStale()) {
    console.log("[e2e] building mock mode into .next-mock ...");
    const result = spawnSync(process.execPath, [nextBin, "build"], { cwd: projectDir, stdio: "inherit", env });
    if (result.status !== 0) process.exit(result.status ?? 1);
  } else {
    console.log("[e2e] .next-mock is up to date, not rebuilding (E2E_FORCE_BUILD=1 to force)");
  }
}

const child = spawn(process.execPath, [nextBin, "start", "--port", port], { cwd: projectDir, stdio: "inherit", env });
const stop = () => child.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => process.exit(code ?? 0));
