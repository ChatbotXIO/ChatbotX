import { readFile } from "node:fs/promises"
import path from "node:path"

/**
 * Keeps the always-loaded agent context under a byte budget.
 *
 * `AGENTS.md` and `CLAUDE.md` are read into every agent session, so each byte
 * is paid on every turn. Growth past the budget means something that belongs in
 * a skill, a docs page, or a lint rule landed in the always-loaded files.
 *
 * Usage: node scripts/check-context-budget.mjs [--limit <bytes>]
 */

const root = process.cwd()
const CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md"]
const DEFAULT_LIMIT = 24_576

const parseLimit = (argv) => {
  const index = argv.indexOf("--limit")

  if (index === -1) {
    return DEFAULT_LIMIT
  }

  const value = Number(argv[index + 1])

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("--limit takes a positive integer number of bytes")
  }

  return value
}

const main = async () => {
  const limit = parseLimit(process.argv.slice(2))
  const sizes = await Promise.all(
    CONTEXT_FILES.map(async (file) => {
      const content = await readFile(path.join(root, file))
      return { file, bytes: content.byteLength }
    }),
  )
  const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0)
  const breakdown = sizes
    .map(({ file, bytes }) => `${file} ${bytes}`)
    .join(", ")

  if (total > limit) {
    console.error(
      `Context budget exceeded: ${total} bytes > limit ${limit} bytes (${breakdown}).`,
    )
    console.error(
      [
        "Move content out of the always-loaded files:",
        "  - a runbook for one kind of task → .agents/skills/<name>/SKILL.md",
        "  - an invariant's full text → docs/agents/invariants.md (keep one line in AGENTS.md)",
        "  - a feature description → docs/<feature>.md, indexed in docs/README.md",
        "  - a rule a script can check → scripts/check-invariants.mjs or biome.json, then drop the prose",
      ].join("\n"),
    )
    process.exit(1)
  }

  console.log(`Context budget OK: ${total} / ${limit} bytes (${breakdown})`)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
