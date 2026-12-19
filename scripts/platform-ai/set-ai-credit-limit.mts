/**
 * DEV ONLY: sets `UserQuota.aiCreditLimit` for one user on a LOCAL database,
 * so AI Platform calls can be tried before the billing portal sells credits.
 *
 * In production only enterprise `publishEntitlements` writes `aiCreditLimit`;
 * no OSS code path does. This script refuses any `DATABASE_URL` whose host is
 * not local (localhost, 127.0.0.1, 0.0.0.0, ::1, or the docker compose
 * `postgres` service).
 *
 * Usage:
 *   pnpm tsx scripts/platform-ai/set-ai-credit-limit.mts \
 *     --tenant-id 1 --email owner@example.com --limit 10000 [--env .env]
 *
 * The email is unique only inside a tenant, hence `--tenant-id`. A user
 * without a `UserQuota` row is reported, never given one. The quota cache
 * (about 60 s) may show the old limit until it expires.
 */
import { parseArgs } from "node:util"

const { values } = parseArgs({
  options: {
    "tenant-id": { type: "string" },
    email: { type: "string" },
    limit: { type: "string" },
    env: { type: "string", default: ".env" },
  },
})

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const tenantId = values["tenant-id"]?.trim()
const email = values.email?.trim()
const limit = values.limit?.trim()
if (!(tenantId && email && limit)) {
  fail(
    "Usage: set-ai-credit-limit.mts --tenant-id <id> --email <email> --limit <credits> [--env .env]",
  )
}
if (!/^\d+$/.test(tenantId as string)) {
  fail(`--tenant-id must be a number, got "${tenantId}"`)
}
if (!/^\d{1,17}(\.\d{1,3})?$/.test(limit as string)) {
  fail(
    `--limit must be a non-negative amount with at most 3 decimals, got "${limit}"`,
  )
}

process.loadEnvFile(values.env)
process.env.SKIP_ENV_CHECK = "true"

const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "::1",
  "postgres",
])
const databaseUrl = process.env.DATABASE_URL ?? ""
let host = ""
try {
  host = new URL(databaseUrl).hostname
} catch {
  fail("DATABASE_URL is missing or not a URL")
}
if (!LOCAL_HOSTS.has(host)) {
  fail(`Refusing to run: DATABASE_URL host "${host}" is not a local database.`)
}

// Relative imports, like scripts/normalize-field-values.mts: this script lives
// outside the workspace packages' dependency graph.
const { db, eq, sql } = await import("../../packages/database/src/client.ts")
const { userQuotaModel } = await import(
  "../../packages/database/src/schema/index.ts"
)
const { userRepository } = await import(
  "../../packages/database/src/repositories/user/index.ts"
)
const { userQuotaRepository } = await import(
  "../../packages/database/src/repositories/user-quota/index.ts"
)

const user = await userRepository.findIdByEmail({
  email: email as string,
  tenantId: tenantId as string,
})
if (!user) {
  fail(`No user with email "${email}" in tenant ${tenantId}.`)
}
const userId = (user as { id: string }).id

const before = await userQuotaRepository.getAiCredits(userId)
if (!before) {
  fail(`User ${userId} has no UserQuota row; this script does not create one.`)
}

await db
  .update(userQuotaModel)
  .set({ aiCreditLimit: sql`${limit}::numeric` })
  .where(eq(userQuotaModel.userId, userId))

const after = await userQuotaRepository.getAiCredits(userId)
process.stdout.write(
  `User ${userId} (${email}, tenant ${tenantId}): aiCreditLimit ${before?.limit} → ${after?.limit}; used ${after?.used}; remaining ${after?.remaining}\n`,
)

// The pool (and anything else the imports opened) keeps the process alive;
// exit like the other scripts in scripts/.
setTimeout(() => process.exit(process.exitCode ?? 0), 500)
