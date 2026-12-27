import { spawn } from "node:child_process"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
const port = process.env.AI_CREDIT_PORT ?? "3137"
const origin = `http://localhost:${port}`
const env = {
  ...process.env,
  BETTER_AUTH_URL: origin,
  NEXT_PUBLIC_BUILDER_URL: origin,
  NEXT_TELEMETRY_DISABLED: "1",
  NODE_OPTIONS: "--max-old-space-size=4096",
  RAYON_NUM_THREADS: "2",
  GOMAXPROCS: "2",
  DATABASE_DEBUG: "false",
}
const child = spawn(
  "python3",
  [
    `${root}/scripts/ai-credit-usage/guard.py`,
    "--rss-mb",
    "10240",
    "--reserve-mb",
    "6144",
    "--timeout",
    "3600",
    "--",
    process.execPath,
    "--max-old-space-size=4096",
    "node_modules/next/dist/bin/next",
    "dev",
    "--hostname",
    "127.0.0.1",
    "--port",
    port,
  ],
  { cwd: `${root}/apps/builder`, env, stdio: "inherit" },
)
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal))
}
child.on("exit", (code) => process.exit(code ?? 1))
