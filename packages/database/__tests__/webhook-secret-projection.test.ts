import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { describe, expect, test } from "vitest"

/**
 * Source scan: `Webhook` carries encrypted signing secrets, so every read that can
 * reach a client, a cache, an event or a log must use the secret-free projection
 * (`webhookColumnsWithoutSecrets` / `webhookColumnsSelection`) or name its columns.
 */

const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const SOURCE_ROOTS = ["apps", "packages", "integrations"]
const SKIPPED_DIRECTORIES = new Set([
  ".next",
  ".turbo",
  "__tests__",
  "dist",
  "migrations",
  "node_modules",
])
const SOURCE_FILE = /\.(ts|tsx)$/
// The one module that selects the secrets on purpose, by explicit column names.
const PRIVILEGED_ACCESSOR =
  "packages/database/src/repositories/webhook/signing-secrets.ts"

const RELATIONAL_READ = /query\.webhookModel\.find(?:First|Many)\(/g
const BARE_SELECT = /\.select\(\)\s*\.from\(\s*webhookModel\s*\)/
const WRITE_THEN_RETURNING = /\.(?:insert|update)\(\s*webhookModel\s*\)/g
// A nested read of the `webhook` relation (`with: { webhook: ... }`) loads the secrets too.
const WITH_OBJECT = /\bwith:\s*\{/g
const NESTED_WEBHOOK_RELATION = /\bwebhook:\s*(?:true\b|\{)/g
const NESTED_WEBHOOK_PREFILTER = /\bwebhook:\s*(?:true\b|\{)/
const SELECT_SCHEMA = /createSelectSchema\(\s*webhookModel\b/g
const WINDOW = 600
const PICK_CALL = /^\s*\.pick\(/

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        yield* sourceFiles(join(directory, entry.name))
      }
    } else if (SOURCE_FILE.test(entry.name)) {
      yield join(directory, entry.name)
    }
  }
}

/** The text of the call or object whose opening bracket is at `open`, up to its match. */
function callText(source: string, open: number): string {
  const opening = source[open]
  const closing = opening === "{" ? "}" : ")"
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === opening) {
      depth += 1
    } else if (source[index] === closing) {
      depth -= 1
      if (depth === 0) {
        return source.slice(open, index + 1)
      }
    }
  }
  return source.slice(open)
}

function violationsIn(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(RELATIONAL_READ)) {
    const call = callText(source, match.index + match[0].length - 1)
    if (!call.includes("columns:")) {
      found.push(`${match[0]} without \`columns\``)
    }
  }
  if (BARE_SELECT.test(source)) {
    found.push("`.select().from(webhookModel)` reads every column")
  }
  for (const withMatch of source.matchAll(WITH_OBJECT)) {
    const withText = callText(source, withMatch.index + withMatch[0].length - 1)
    for (const match of withText.matchAll(NESTED_WEBHOOK_RELATION)) {
      const isObject = match[0].endsWith("{")
      const options = isObject
        ? callText(withText, match.index + match[0].length - 1)
        : ""
      if (!options.includes("columns:")) {
        found.push("nested `webhook` relation read without `columns`")
      }
    }
  }
  for (const match of source.matchAll(WRITE_THEN_RETURNING)) {
    if (
      source.slice(match.index, match.index + WINDOW).includes(".returning()")
    ) {
      found.push("bare `.returning()` on webhookModel")
    }
  }
  for (const match of source.matchAll(SELECT_SCHEMA)) {
    const call = callText(source, match.index + "createSelectSchema".length)
    const after = source.slice(
      match.index + "createSelectSchema".length + call.length,
    )
    if (!PICK_CALL.test(after)) {
      found.push("`createSelectSchema(webhookModel)` without `.pick`")
    }
  }
  return found
}

describe("violationsIn", () => {
  test("flags each unprojected read", () => {
    expect(
      violationsIn("db.query.webhookModel.findFirst({ where: {} })"),
    ).toHaveLength(1)
    expect(violationsIn("tx.select().from(webhookModel)")).toHaveLength(1)
    expect(
      violationsIn("db.insert(webhookModel).values(v).returning()"),
    ).toHaveLength(1)
    expect(
      violationsIn("createSelectSchema(webhookModel, { id })"),
    ).toHaveLength(1)
    expect(
      violationsIn("db.query.x.findMany({ with: { webhook: true } })"),
    ).toHaveLength(1)
  })

  test("accepts projected reads", () => {
    expect(
      violationsIn("db.query.webhookModel.findMany({ columns: { id: true } })"),
    ).toEqual([])
    expect(
      violationsIn(
        "db.insert(webhookModel).values(v).returning(webhookColumnsSelection())",
      ),
    ).toEqual([])
    expect(
      violationsIn(
        "createSelectSchema(webhookModel, { id }).pick({ id: true })",
      ),
    ).toEqual([])
    expect(
      violationsIn(
        "db.query.x.findMany({ with: { webhook: { columns: webhookColumnsWithoutSecrets } } })",
      ),
    ).toEqual([])
  })
})

test("no source file reads a Webhook row with its signing secrets", () => {
  const violations: string[] = []
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(join(REPO_ROOT, root))) {
      const path = relative(REPO_ROOT, file)
      if (path === PRIVILEGED_ACCESSOR) {
        continue
      }
      const source = readFileSync(file, "utf8")
      if (
        !(
          source.includes("webhookModel") ||
          NESTED_WEBHOOK_PREFILTER.test(source)
        )
      ) {
        continue
      }
      for (const violation of violationsIn(source)) {
        violations.push(`${path}: ${violation}`)
      }
    }
  }

  expect(violations).toEqual([])
})
