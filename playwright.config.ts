import { defineConfig } from "@playwright/test";

// UI tests against mock mode: in-memory database, simulated charger, no real
// Zaptec/Smartcar/push. Uses the installed Microsoft Edge (channel "msedge")
// so no Playwright browser download is needed.
//
// Parallel, one mock server per worker: worker i talks only to its own
// server on port 3101 + i (scripts/e2e-server.mjs: a production build of mock
// mode under `next start`; each server is its own process with its own
// in-memory database and charger). 3100 is left to `npm run dev:mock`.
//
// Within a file the tests run in order on one worker (fullyParallel: false);
// each file resets its server to the seed in beforeAll and each test sets up
// the state it needs through the /dev/mock presets. Files are what's spread
// over the workers, so keep them roughly the same length.
//
//   npm run test:e2e           the whole suite
//   npm run test:e2e:smoke     the @smoke tests: the main screens and flows
//   E2E_WORKERS=1 ...          one server, one worker (e.g. to debug)
//   E2E_BASE_URL=http://localhost:3100 ...
//                              against a server you already run (e.g.
//                              `npm run dev:mock`): one worker, no servers
//                              started. The tests reset its data.
const EXTERNAL = process.env.E2E_BASE_URL;
const WORKERS = EXTERNAL ? 1 : Math.max(1, Number(process.env.E2E_WORKERS ?? 3));
const E2E_BASE_PORT = 3101;

// Playwright loads this config in every worker process too, with the
// worker's slot (0 .. workers-1) in TEST_PARALLEL_INDEX, so this points each
// worker at its own server -- also for pages made with browser.newPage() in
// beforeAll. The runner process itself has no slot and only uses webServer.
const slot = Number(process.env.TEST_PARALLEL_INDEX ?? 0);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: WORKERS,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: EXTERNAL ?? `http://localhost:${E2E_BASE_PORT + slot}`,
    channel: "msedge",
    locale: "nb-NO",
    timezoneId: "Europe/Oslo",
    viewport: { width: 390, height: 844 },
    trace: "retain-on-failure",
  },
  // Started one after another: the first rebuilds .next-mock when the source
  // changed, the others reuse that build. Locally a server already running on
  // its port (e.g. `node scripts/e2e-server.mjs --port 3101` kept open
  // between runs) is reused; on CI they are always fresh.
  webServer: EXTERNAL
    ? undefined
    : Array.from({ length: WORKERS }, (_, i) => ({
        command: `node scripts/e2e-server.mjs --port ${E2E_BASE_PORT + i}${i === 0 ? " --build" : ""}`,
        url: `http://localhost:${E2E_BASE_PORT + i}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
      })),
});
