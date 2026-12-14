import { defineConfig, devices } from "@playwright/test"
import {
  AUTH_FILE,
  E2E_BASE_URL,
  E2E_REALTIME_HEALTH_URL,
} from "./e2e/fixtures/environment"

const isCi = Boolean(process.env.CI)
const NEXT_DEV_STARTUP_MS = 180_000

// One origin for the whole stack: auth only trusts the origin the builder
// itself is configured with, so these variables point it at the test URL.
const originEnv = {
  BETTER_AUTH_URL: E2E_BASE_URL,
  NEXT_PUBLIC_BUILDER_URL: E2E_BASE_URL,
  NEXT_PUBLIC_BROKER_URL: E2E_BASE_URL,
  NEXT_PUBLIC_EDITION: "community",
  // Otherwise the realtime socket URL is wss:// and a plain-http localhost cannot connect.
  FORCE_PUBLIC_HTTPS: "false",
}

export default defineConfig({
  testDir: "e2e",
  testMatch: ["**/*.e2e.ts", "**/*.setup.ts"],
  snapshotPathTemplate:
    "{testDir}/__screenshots__/{platform}{/projectName}/{testFilePath}/{arg}{ext}",
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCi,
  retries: 0,
  // A spec opens the inbox several times; with `CI` set (a slow machine, a
  // cold dev server) each load can take seconds. The suite is run by hand only.
  timeout: isCi ? 60_000 : 30_000,
  reporter: isCi
    ? [["github"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: E2E_BASE_URL,
    locale: "en-US",
    timezoneId: "UTC",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  expect: {
    // With `CI` set the builder is assumed slow (a dev server on a small
    // machine): a warm inbox page can take up to ~6 s (1-2 s normally).
    timeout: isCi ? 15_000 : 5000,
    toHaveScreenshot: {
      animations: "disabled",
      maxDiffPixelRatio: 0.01,
      stylePath: "./e2e/screenshot.css",
    },
  },
  projects: [
    { name: "setup", testMatch: /.*\.setup\.ts/ },
    {
      name: "chromium",
      testMatch: /.*\.e2e\.ts/,
      use: { ...devices["Desktop Chrome"], storageState: AUTH_FILE },
      dependencies: ["setup"],
    },
  ],
  // The stack is started before the fixtures (they call the API and wait on
  // the worker), by hand before a local run, and reused here.
  // These entries start builder and realtime only when nothing is running
  // yet; the worker has no HTTP endpoint and is always started separately.
  webServer: [
    {
      name: "builder",
      command: "pnpm dev",
      url: `${E2E_BASE_URL}/api/health`,
      reuseExistingServer: true,
      timeout: NEXT_DEV_STARTUP_MS,
      env: originEnv,
    },
    {
      name: "realtime",
      command: "pnpm --filter realtime dev",
      cwd: "../..",
      url: E2E_REALTIME_HEALTH_URL,
      reuseExistingServer: true,
      env: originEnv,
    },
  ],
})
