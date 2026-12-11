// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the conversation-kind exceptions quote source lines that contain `${...}`
import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"

/**
 * Enforces the mechanical AGENTS.md invariants that Biome cannot express.
 *
 * Each check here used to live only as prose an agent had to remember. A rule a
 * script can verify belongs in `pnpm lint`, not in the always-loaded context.
 * The direct-`db` import ban lives in `biome.json` (`noRestrictedImports`).
 */

const root = process.cwd()

const TSDOWN_ROOTS = [
  "packages/",
  "integrations/",
  "apps/worker/",
  "apps/cli/",
  "apps/mcp-server/",
  "apps/javascript-executor/",
]
const SERVER_ROOTS = ["apps/", "packages/", "integrations/"]
const RELATIONS_INDEX = "packages/database/src/relations/index.ts"

// Legacy runtime dynamic imports kept on purpose; never add to this list.
const DYNAMIC_IMPORT_ALLOWLIST = new Set([
  // Loads AsyncLocalStorage lazily so the module still imports on the Edge Runtime.
  "packages/events/src/trigger/context.ts",
])

const SOURCE_FILE = /\.(ts|tsx|mts|cts)$/
const TEST_PATH = /(^|\/)__tests__\/|\.(test|spec)\.tsx?$/
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/
const RUNTIME_DYNAMIC_IMPORT =
  /(\bawait\s+import\(|=>\s*import\(|\bimport\([^)]*\)\s*\.then\b)/
const LOGGER_ERROR_KEY =
  /\.(fatal|error|warn|info|debug|trace)\(\s*\{\s*error\s*[,}]/
const PRISMA_IMPORT = /from\s+["']@prisma\//
// Hand-rolled "is this conversation direct / comment" tests (AGENTS.md
// invariant 28). The kind comes from `conversationKindOfSource` (TypeScript) or
// the predicates of `packages/database/src/queries/conversation.ts` (SQL).
const CONVERSATION_KIND_PATTERNS = [
  /LIKE\s+'email:%'/,
  /like:\s*["']email:%["']/,
  /!\s*isDirectConversationSource\(/,
  /\bsourceId\s*(!==?|===?)\s*null\b/,
  /isNotNull\(\s*conversationModel\.sourceId\s*\)/,
  /sourceId\}\s*IS NOT NULL/,
]

// Identity tests, not kind tests: each line is exempt by its exact text.
const CONVERSATION_KIND_EXCEPTIONS = [
  {
    file: "apps/worker/src/integration/handlers/delete-message-history/index.ts",
    exactLineText: "if (conversation.sourceId === null) {",
    reason: "identity: only the canonical DM has history to delete",
  },
  {
    file: "apps/worker/src/integration/handlers/received-message.ts",
    exactLineText: "? candidate.sourceId === null &&",
    reason: "a message's own sourceId, not a conversation's",
  },
  {
    file: "apps/worker/src/integration/handlers/step-handlers.ts",
    exactLineText: "if (conversation.sourceId !== null) {",
    reason: "identity: the contact opened a DM only on the canonical DM",
  },
  {
    file: "packages/business/src/broadcast/service.ts",
    exactLineText: "THEN ${conversationModel.sourceId} LIKE 'email:%'",
    reason: "identity: the SMTP broadcast thread",
  },
  {
    file: "packages/business/src/conversation/service.ts",
    exactLineText:
      'OR: [{ sourceId: { isNull: true } }, { sourceId: { like: "email:%" } }],',
    reason:
      "identity: findLatestSmtpConversationByContact looks up the DM or email threads",
  },
  {
    file: "packages/business/src/conversation/service.ts",
    exactLineText: "sourceId: sourceId === null ? { isNull: true } : sourceId,",
    reason: "identity: exact (contact, sourceId) lookup",
  },
  {
    file: "packages/business/src/contact-activity/origin.ts",
    exactLineText: "conversation.sourceId === null &&",
    reason: "identity: only the canonical DM has an origin",
  },
  {
    file: "packages/business/src/response-sla/service.ts",
    exactLineText: "(current.sourceId !== null &&",
    reason: "identity: the response SLA runs on direct and email conversations",
  },
  {
    file: "packages/database/src/partials/message.ts",
    exactLineText: "message.sourceId === null &&",
    reason: "a message's own sourceId, not a conversation's",
  },
  {
    file: "packages/database/src/queries/conversation.ts",
    exactLineText: "sql`(${sourceId} IS NULL OR ${sourceId} LIKE 'email:%')`",
    reason: "the classifier: direct",
  },
  {
    file: "packages/database/src/queries/conversation.ts",
    exactLineText:
      "sql`(${sourceId} IS NOT NULL AND ${sourceId} LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)})`",
    reason: "the classifier: review",
  },
  {
    file: "packages/database/src/queries/conversation.ts",
    exactLineText:
      "sql`(${sourceId} IS NOT NULL AND ${sourceId} NOT LIKE 'email:%' AND ${sourceId} NOT LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)})`",
    reason: "the classifier: comment",
  },
  {
    file: "packages/database/src/schema/conversation.ts",
    exactLineText: ".where(sql`${table.sourceId} IS NOT NULL`),",
    reason: "index predicate, not a kind test",
  },
  {
    file: "packages/utils/src/conversation.ts",
    exactLineText: "if (sourceId === null || sourceId === undefined) {",
    reason: "the classifier itself",
  },
]

const RELATIONS_IMPORT = /import\s*\{([^}]*)\}\s*from\s*["']\.\/[^"']+["']/g

const violations = []
const report = (file, line, message) =>
  violations.push({ location: line ? `${file}:${line}` : file, message })

const listTrackedSources = () =>
  execFileSync("git", ["ls-files", "-z", "apps", "packages", "integrations"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => SOURCE_FILE.test(file) && !TEST_PATH.test(file))

const startsWithAny = (file, prefixes) =>
  prefixes.some((prefix) => file.startsWith(prefix))

const checkLines = (file, lines) => {
  const isTsdown = startsWithAny(file, TSDOWN_ROOTS)
  const isServer = startsWithAny(file, SERVER_ROOTS)

  lines.forEach((text, index) => {
    if (COMMENT_LINE.test(text)) {
      return
    }

    const line = index + 1

    if (
      isTsdown &&
      !DYNAMIC_IMPORT_ALLOWLIST.has(file) &&
      RUNTIME_DYNAMIC_IMPORT.test(text)
    ) {
      report(
        file,
        line,
        "dynamic import() breaks the tsdown build; use a static import (.agents/rules/no-dynamic-import.md)",
      )
    }

    if (isServer && LOGGER_ERROR_KEY.test(text)) {
      report(
        file,
        line,
        "log the error under `err`, not `error`, or pino drops the stack trace (AGENTS.md invariant 20)",
      )
    }

    if (
      CONVERSATION_KIND_PATTERNS.some((pattern) => pattern.test(text)) &&
      !CONVERSATION_KIND_EXCEPTIONS.some(
        (exception) =>
          exception.file === file && exception.exactLineText === text.trim(),
      )
    ) {
      report(
        file,
        line,
        "derive the conversation kind with `conversationKindOfSource` or the predicates in `packages/database/src/queries/conversation.ts` (AGENTS.md invariant 28)",
      )
    }

    if (PRISMA_IMPORT.test(text)) {
      report(
        file,
        line,
        "this project uses Drizzle only, never Prisma (AGENTS.md invariant 8)",
      )
    }
  })
}

// A relations file that is imported but never spread into the `relations`
// object silently breaks Drizzle relational queries (AGENTS.md invariant 2).
const checkRelationsIndex = async () => {
  const content = await readFile(path.join(root, RELATIONS_INDEX), "utf8")
  const importedNames = [...content.matchAll(RELATIONS_IMPORT)].flatMap(
    (match) =>
      match[1]
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
  )

  for (const name of importedNames) {
    const uses = content.match(new RegExp(`\\b${name}\\b`, "g")) ?? []

    if (uses.length < 2) {
      report(
        RELATIONS_INDEX,
        null,
        `\`${name}\` is imported but not added to the relations object`,
      )
    }
  }
}

const main = async () => {
  const files = listTrackedSources()

  for (const file of files) {
    const content = await readFile(path.join(root, file), "utf8")
    checkLines(file, content.split("\n"))
  }

  await checkRelationsIndex()

  if (violations.length > 0) {
    console.error(`Invariant check failed (${violations.length} problem(s)):`)

    for (const { location, message } of violations) {
      console.error(`  ${location}: ${message}`)
    }

    process.exit(1)
  }

  console.log(`Checked ${files.length} source files — invariants hold`)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
