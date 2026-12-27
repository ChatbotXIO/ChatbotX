import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const root = resolve(import.meta.dirname, "../..")
const out = process.env.AI_CREDIT_ARTIFACTS ?? "/tmp/ai-credit-usage-e2e"
const origin = process.env.AI_CREDIT_BASE_URL ?? "http://localhost:3137"
mkdirSync(out, { recursive: true })
const results = []
async function run(name, command, args, options = {}) {
  const fd = openSync(`${out}/${name}.log`, "w", 0o600)
  const child = spawn(command, args, {
    cwd: root,
    env: process.env,
    stdio: ["ignore", fd, fd],
    ...options,
  })
  closeSync(fd)
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject)
    child.on("exit", resolve)
  })
  results.push({ name, code })
  writeFileSync(`${out}/run.json`, JSON.stringify(results, null, 2))
  if (code !== 0) {
    throw new Error(`${name} failed (${code}); inspect ${out}/${name}.log`)
  }
}
let server
try {
  await run("typecheck", "python3", [
    "scripts/ai-credit-usage/guard.py",
    "--rss-mb",
    "11264",
    "--reserve-mb",
    "6144",
    "--timeout",
    "1200",
    "--",
    process.execPath,
    "--max-old-space-size=10240",
    "apps/builder/node_modules/typescript/bin/tsc",
    "--noEmit",
    "-p",
    "apps/builder/tsconfig.json",
  ])
  await run("seed", "pnpm", [
    "--filter",
    "builder",
    "exec",
    "dotenv",
    "-e",
    "../../.env",
    "--",
    "node",
    "../../scripts/ai-credit-usage/seed.mjs",
  ])
  const fd = openSync(`${out}/server.log`, "w", 0o600)
  server = spawn(
    "pnpm",
    [
      "--filter",
      "builder",
      "exec",
      "dotenv",
      "-e",
      "../../.env",
      "--",
      "node",
      "../../scripts/ai-credit-usage/server.mjs",
    ],
    { cwd: root, env: process.env, stdio: ["ignore", fd, fd], detached: true },
  )
  closeSync(fd)
  let ready = false
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) {
      throw new Error("Builder exited; inspect server.log")
    }
    try {
      const response = await fetch(`${origin}/api/auth/ok`, {
        signal: AbortSignal.timeout(5000),
      })
      if (response.ok) {
        ready = true
        break
      }
    } catch {
      /* Cold-start connection attempts can fail until Next is ready. */
    }
    await delay(1000)
  }
  if (!ready) {
    throw new Error("Builder readiness timeout")
  }
  await run("ui", process.execPath, ["scripts/ai-credit-usage/ui.mjs"])
  console.log(
    `Verification passed. Results: ${out}. Seeded data retained for inspection; use seed.mjs --cleanup when finished.`,
  )
} finally {
  if (server?.pid && server.exitCode === null) {
    process.kill(-server.pid, "SIGTERM")
    await delay(2000)
  }
}
