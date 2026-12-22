// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, test } from "vitest"

const schema = await import("@chatbotx.io/database/schema")
const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const SOURCE_ROOT = join(REPO_ROOT, "apps/builder/src")
const DATABASE_TYPES = join(REPO_ROOT, "packages/database/src/types.ts")

const SECRET_COLUMN =
  /^(auth|encryptedAuth|token|encryptedToken|shareToken|uploadToken|subscriptionToken|inboundToken|idToken|refreshToken|password|secret|clientSecret|callbackSecretEncrypted|privateKey|encryptedKey|credential|connectionAuthorizations|\w*[aA]ccessToken)$/

const ALLOW_LIST: Record<string, string[]> = {
  // The webhook owner must copy the inbound URL, which contains the token.
  "apps/builder/src/features/inbound-webhooks/components/inbound-webhook-editor.tsx":
    ["InboundWebhookModel"],
}

/** Secret columns whose name alone would not give them away. */
const EXTRA_SECRET_COLUMNS: Record<string, string> = {
  platformCredentialModel: "value",
}

const MODEL_DECLARATION =
  /export type (\w+) =\s*typeof schema\.(\w+)\.\$inferSelect/g
const USE_CLIENT = /^(\s|\/\/.*\n|\/\*[\s\S]*?\*\/)*["']use client["']/
const USE_SERVER = /^\s*["']use server["']/m
const IMPORT_STATEMENT = /^import\s[^"']*?from\s+["'][^"']+["']/gm
const SOURCE_FILE = /\.tsx?$/

/** Secret columns of every exported table, keyed by its whole-row type name. */
function secretModels(): Map<string, string[]> {
  const tables = new Map<string, unknown>(Object.entries(schema))
  const models = new Map<string, string[]>()
  for (const [, typeName = "", tableName = ""] of readFileSync(
    DATABASE_TYPES,
    "utf8",
  ).matchAll(MODEL_DECLARATION)) {
    const table = tables.get(tableName)
    if (!table) {
      throw new Error(`${typeName}: schema.${tableName} is not exported`)
    }
    // A drizzle table exposes its columns as its own enumerable keys.
    const secrets = Object.keys(table).filter(
      (column) =>
        SECRET_COLUMN.test(column) ||
        EXTRA_SECRET_COLUMNS[tableName] === column,
    )
    if (secrets.length > 0) {
      models.set(typeName, secrets)
    }
  }
  return models
}

/**
 * Secret whole-row types a source file uses. `Pick<Model, ...>`,
 * `Model["column"]` and an `Omit` naming every secret column are fine.
 * Import aliases are followed; types that wrap a model are not.
 */
function wholeSecretRows(
  source: string,
  models: ReadonlyMap<string, readonly string[]>,
): string[] {
  const body = source.replace(IMPORT_STATEMENT, "")
  return [...models].flatMap(([typeName, secrets]) => {
    const aliases = source.matchAll(
      new RegExp(`\\b${typeName}\\s+as\\s+(\\w+)`, "g"),
    )
    const names = [typeName, ...[...aliases].map(([, alias]) => alias)]
    // `Model["column"]` is exempt, `Model[]` is not.
    const uses = body.matchAll(
      new RegExp(
        `(Pick<\\s*|Omit<\\s*)?\\b(?:${names.join("|")})\\b(?!\\s*\\[\\s*["'])`,
        "g",
      ),
    )
    const isWhole = [...uses].some((use) => {
      const [, wrapper] = use
      if (!wrapper) {
        return true
      }
      if (wrapper.startsWith("Pick")) {
        return false
      }
      const rest = body.slice(use.index + use[0].length)
      const omitted = rest.slice(0, rest.indexOf(">"))
      return !secrets.every((column) => omitted.includes(`"${column}"`))
    })
    return isWhole ? [typeName] : []
  })
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => SOURCE_FILE.test(path) && !path.includes("__tests__"))
    .map((path) => join(directory, path))
}

describe("secret whole-row scanner", () => {
  const models = new Map([["SecretModel", ["auth", "token"]]])
  const scan = (source: string) => wholeSecretRows(source, models)

  test("flags the whole row, also inside a container type", () => {
    expect(scan("type P = { row: SecretModel }")).toEqual(["SecretModel"])
    expect(scan("useState<Action<SecretModel> | null>()")).toEqual([
      "SecretModel",
    ])
    expect(scan('type P = Omit<SecretModel, "auth">')).toEqual(["SecretModel"])
  })

  test("flags arrays, aliased imports and code after a bare import", () => {
    expect(scan("type P = { rows: SecretModel[] }")).toEqual(["SecretModel"])
    expect(
      scan('import type { SecretModel as R } from "x"\ntype P = { row: R }'),
    ).toEqual(["SecretModel"])
    expect(
      scan(
        'import "server-only"\ntype P = { row: SecretModel }\nexport { x } from "y"',
      ),
    ).toEqual(["SecretModel"])
  })

  test("accepts projections and ignores the import itself", () => {
    expect(
      scan('import type { SecretModel } from "@chatbotx.io/database/types"'),
    ).toEqual([])
    expect(scan('type P = Pick<SecretModel, "id">')).toEqual([])
    expect(scan('type P = SecretModel["id"]')).toEqual([])
    expect(scan('type P = Omit<SecretModel, "auth" | "token">')).toEqual([])
  })

  test("derives the secret models from the schema columns", () => {
    const derived = secretModels()

    expect(derived.get("WorkspaceModel")).toContain("token")
    expect(derived.get("IntegrationWebchatModel")).toContain("auth")
    expect(derived.get("PlatformCredentialModel")).toContain("value")
    expect(derived.has("AIAgentModel")).toBe(false)
  })
})

describe("client components", () => {
  test("never accept a whole row of a table with a secret column", () => {
    const models = secretModels()
    const offenders: Record<string, string[]> = {}

    for (const file of sourceFiles(SOURCE_ROOT)) {
      const source = readFileSync(file, "utf8")
      if (!USE_CLIENT.test(source)) {
        continue
      }
      const rows = wholeSecretRows(source, models)
      if (rows.length > 0) {
        offenders[file.slice(REPO_ROOT.length + 1)] = rows
      }
    }

    expect(offenders).toStrictEqual(ALLOW_LIST)
  })
})

// Neither module checks access itself, so neither may be a callable endpoint.
test.each([
  "workspace-members",
  "ai-agents",
])("%s queries are not server actions", (feature) => {
  const source = readFileSync(
    join(SOURCE_ROOT, `features/${feature}/queries/index.ts`),
    "utf8",
  )

  expect(source).not.toMatch(USE_SERVER)
})
