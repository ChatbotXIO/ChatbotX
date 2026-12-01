// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { describe, expect, test } from "vitest"

const SOURCE_FILE = /\.(ts|tsx|mts)$/
const TEST_FILE = /\.test\.tsx?$/
const STORE_BINDINGS_FILE = /\/store-bindings[^/]*\.ts$/
const INTERNAL_STORE_IMPORT = /internal\/integration-store/
const RAW_ROW_READ = /\b(getAIIntegrationInDB|getCachedAIIntegration)\b/

/**
 * Runtime boundary for AI integrations: runtime code gets an integration only
 * through `findRuntimeAIIntegration` (`aiIntegrationService.findBy`), which
 * turns a platform-managed row into an in-memory grant whose provider instance
 * admits every HTTP request. Reading the raw row, or parsing an AI key from it,
 * anywhere else would let a caller bypass admission (or send a platform
 * pointer as a key). See docs/ai-billing/ai-platform-providers.md.
 */
const repoRoot = join(import.meta.dirname, "..", "..", "..")

const scanRoots = [
  ...readdirSync(join(repoRoot, "apps")).map((app) => join("apps", app, "src")),
  join("packages", "ai", "src", "server"),
  join("packages", "business", "src"),
  join("packages", "connections", "src"),
  ...readdirSync(join(repoRoot, "integrations")).map((integration) =>
    join("integrations", integration, "src"),
  ),
]

const toPosix = (path: string) => path.split(sep).join("/")

const listSourceFiles = (dir: string): string[] => {
  const absolute = join(repoRoot, dir)
  let entries: string[]
  try {
    entries = readdirSync(absolute)
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    if (entry === "node_modules" || entry === "__tests__") {
      return []
    }
    const path = join(absolute, entry)
    if (statSync(path).isDirectory()) {
      return listSourceFiles(relative(repoRoot, path))
    }
    return SOURCE_FILE.test(entry) && !TEST_FILE.test(entry)
      ? [toPosix(relative(repoRoot, path))]
      : []
  })
}

const files = scanRoots.flatMap(listSourceFiles)
const read = (file: string) => readFileSync(join(repoRoot, file), "utf8")

/** May read raw rows / parse AI keys — each entry says why. */
const allowlist = new Map<string, string>([
  [
    "packages/ai/src/server/factory.ts",
    "builds provider instances from a runtime integration",
  ],
  ["packages/ai/src/server/platform-model.ts", "admission fetch"],
  ["packages/ai/src/server/runtime-integration.ts", "the boundary itself"],
  [
    "packages/ai/src/server/internal/integration-store.ts",
    "raw row store, internal",
  ],
  [
    "packages/ai/src/server/openai-compatible.ts",
    "openaiCompatible is BYOK-only (user-entered endpoint, never platform)",
  ],
  [
    "packages/business/src/connection/credential-providers.ts",
    "connect-time verify of an own key",
  ],
  [
    "packages/business/src/integration-openrouter/service.ts",
    "write path: stores an own key",
  ],
  [
    "packages/business/src/integration-ai-provider/connect.ts",
    "write path: stores an own key",
  ],
  [
    "integrations/openai/src/integration.ts",
    "no dependent package (asserted below)",
  ],
])
const isAllowed = (file: string) =>
  allowlist.has(file) || STORE_BINDINGS_FILE.test(file)

const AI_INTEGRATION_MARKER =
  /integration(Openai|Gemini|Claude|Deepseek|Openrouter|Muse)Model|Integration(OpenAI|Gemini|Claude|Deepseek|Openrouter|Muse)Model|aiIntegrationService|AIIntegrationModel|RuntimeAIIntegration|integrationOpenAIService|integrationGeminiService|\bcreate(OpenAI|Google|Anthropic|DeepSeek|OpenRouter|Muse)\b/
const KEY_PARSE = /secretTextAuthSchema|\.secretText\b/

describe("AI integration runtime boundary", () => {
  test("scans a real tree", () => {
    expect(files.length).toBeGreaterThan(500)
    expect(files).toContain("packages/ai/src/server/factory.ts")
  })

  test("nothing outside the boundary imports the internal row store", () => {
    const offenders = files.filter(
      (file) =>
        INTERNAL_STORE_IMPORT.test(read(file)) &&
        !file.startsWith("packages/ai/src/server/internal/") &&
        file !== "packages/ai/src/server/runtime-integration.ts" &&
        file !== "packages/ai/src/server/cache.ts" &&
        file !== "packages/ai/src/server/factory.ts",
    )
    expect(offenders).toEqual([])
  })

  test("nothing reads raw AI integration rows", () => {
    const offenders = files.filter(
      (file) =>
        RAW_ROW_READ.test(read(file)) &&
        !file.startsWith("packages/ai/src/server/internal/") &&
        file !== "packages/ai/src/server/runtime-integration.ts",
    )
    expect(offenders).toEqual([])
  })

  test("only allowlisted files parse an AI provider key", () => {
    const offenders = files.filter((file) => {
      if (isAllowed(file)) {
        return false
      }
      const source = read(file)
      return KEY_PARSE.test(source) && AI_INTEGRATION_MARKER.test(source)
    })
    expect(offenders).toEqual([])
  })

  test("no package depends on @chatbotx.io/integration-openai", () => {
    const manifests = ["apps", "packages", "integrations"].flatMap((group) =>
      readdirSync(join(repoRoot, group)).map((name) =>
        join(repoRoot, group, name, "package.json"),
      ),
    )
    const dependents = manifests.filter((manifest) => {
      let json: Record<string, Record<string, string> | string>
      try {
        json = JSON.parse(readFileSync(manifest, "utf8"))
      } catch {
        return false
      }
      if (json.name === "@chatbotx.io/integration-openai") {
        return false
      }
      return ["dependencies", "devDependencies", "peerDependencies"].some(
        (field) => {
          const deps = json[field]
          return (
            typeof deps === "object" &&
            deps !== null &&
            "@chatbotx.io/integration-openai" in deps
          )
        },
      )
    })
    expect(dependents.map((path) => toPosix(relative(repoRoot, path)))).toEqual(
      [],
    )
  })
})
