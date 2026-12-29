import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import type { Client as PgClient } from "pg"

const execFileAsync = promisify(execFile)
// The migration runner lives in the database package.
const packageRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "database",
)

// `pg` is a dependency of the database package, which owns the migration runner.
const { Client } = createRequire(path.join(packageRoot, "package.json"))(
  "pg",
) as { Client: new (config: { connectionString: string }) => PgClient }

/** A database name no other suite or run uses: `<prefix>_<suite>_<pid>`. */
export const throwawayDatabaseName = (suite: string): string =>
  `${process.env.TEST_DATABASE_NAME_PREFIX ?? "ads_lead"}_${suite}_${process.pid}`

export const urlForDatabase = (serverUrl: string, name: string): string => {
  const url = new URL(serverUrl)
  url.pathname = `/${name}`
  return url.toString()
}

export type ThrowawayDatabase = {
  url: string
  drop: () => Promise<void>
}

/**
 * A database of its own with the whole migration chain applied through the real runner, for a
 * suite that flips global state (triggers, the rollout row) other suites must not see. Needs a
 * role that may `CREATE DATABASE` and create the chain's extensions; returns null otherwise so
 * the suite skips.
 */
export const createThrowawayDatabase = async (
  serverUrl: string,
  suite: string,
): Promise<ThrowawayDatabase | null> => {
  const admin = new Client({ connectionString: serverUrl })
  await admin.connect()
  const name = throwawayDatabaseName(suite)
  try {
    const { rows } = await admin.query<{ rolsuper: boolean }>(
      "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
    )
    if (rows[0]?.rolsuper !== true) {
      return null
    }
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    await admin.query(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.end()
  }
  const url = urlForDatabase(serverUrl, name)
  await execFileAsync(
    process.execPath,
    [path.join(packageRoot, "scripts", "run-migrations.mjs")],
    { cwd: packageRoot, env: { ...process.env, DATABASE_URL: url } },
  )
  return {
    url,
    drop: async () => {
      const dropper = new Client({ connectionString: serverUrl })
      await dropper.connect()
      try {
        await dropper.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      } finally {
        await dropper.end()
      }
    },
  }
}
