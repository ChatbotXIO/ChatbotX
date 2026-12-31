// @vitest-environment node

import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { CONTACT_ACTIVITY_FILTERS } from "@chatbotx.io/database/partials"
import {
  type JSONSchema,
  OpenAPIGenerator,
  simplifyComposedObjectJsonSchemasAndRefs,
} from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeAll, describe, expect, test, vi } from "vitest"
import { ONE_TIME_URL_PROCEDURES } from "@/lib/idempotency/api-idempotency"
import { IDEMPOTENCY_EXEMPT_PATHS } from "@/lib/idempotency/constants"

// `@/routers/public` transitively imports every feature's `api/public.ts`,
// which pulls in `@chatbotx.io/database/client` (opens a real `pg.Pool` at
// module load) via feature `queries`/`actions` modules, and `@/orpc`'s
// `authorizedAPI` chain, which boots the full better-auth stack via
// `@/middlewares/auth`. Neither is reachable from this test (it only
// inspects generated route metadata, never calls a handler), so both are
// stubbed to keep the import side-effect-free — mirrors the precedent in
// workspace-token-scope-enforcement.test.ts and
// broadcasts-workspace-token-scope.test.ts.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

type JsonSchema = {
  allOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  description?: string
  enum?: string[]
  oneOf?: JsonSchema[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  type?: string
}

type SpecOperation = {
  bodySchema?: JsonSchema
  description?: string
  method: string
  operationId: string
  parameters: Array<{
    description?: string
    name: string
    schema?: JsonSchema
  }>
  path: string
  responseStatuses: string[]
  security?: Record<string, string[]>[]
  summary?: string
  tags: string[]
}

const LEGACY_WORKSPACE_TOKEN_PATTERN = /workspace[_.]?token/i
const LEGACY_API_SUFFIX_PATTERN = /[_.]api$/i

let operations: SpecOperation[]
let responseSchemasByOperationId: Record<string, unknown>
let requestSchemasByOperationId: Record<string, unknown[]>
let componentSchemas: Record<string, unknown>
let specDocument: unknown

// Recursively collects every property key across a JSON schema, including
// through $ref (resolved against `components.schemas`), allOf/oneOf/anyOf,
// and array items — a top-level "no workspaceId" check would miss it if the
// converter nested the field inside a $ref or a combinator.
function collectSchemaPropertyKeys(
  schema: unknown,
  components: Record<string, unknown>,
  keys: Set<string>,
  seenRefs: Set<string>,
): void {
  if (!schema || typeof schema !== "object") {
    return
  }

  const node = schema as Record<string, unknown>

  if (typeof node.$ref === "string") {
    if (seenRefs.has(node.$ref)) {
      return
    }
    seenRefs.add(node.$ref)
    const refName = node.$ref.split("/").pop()
    const resolved = refName ? components[refName] : undefined
    collectSchemaPropertyKeys(resolved, components, keys, seenRefs)
    return
  }

  if (node.properties && typeof node.properties === "object") {
    for (const [key, value] of Object.entries(
      node.properties as Record<string, unknown>,
    )) {
      keys.add(key)
      collectSchemaPropertyKeys(value, components, keys, seenRefs)
    }
  }

  for (const combinator of ["allOf", "oneOf", "anyOf"] as const) {
    const branches = node[combinator]
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        collectSchemaPropertyKeys(branch, components, keys, seenRefs)
      }
    }
  }

  if (node.items) {
    collectSchemaPropertyKeys(node.items, components, keys, seenRefs)
  }
}

const PRODUCT_NAME_PATTERN = /chatbotx/i

// Collects every human-readable copy string (`summary`/`description`) in the
// generated document, including schema field descriptions from zod
// `.describe()`. Deliberately key-scoped: `chatbotx` is a legitimate
// ChannelType enum member (packages/database/src/partials/integration.ts), so
// a document-wide string match would be a false positive.
function collectCopyStrings(
  node: unknown,
  path: string,
  found: Array<{ path: string; text: string }>,
): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      collectCopyStrings(item, `${path}[${index}]`, found)
    })
    return
  }
  if (!node || typeof node !== "object") {
    return
  }
  for (const [key, value] of Object.entries(node)) {
    if (
      (key === "summary" || key === "description") &&
      typeof value === "string"
    ) {
      found.push({ path: `${path}.${key}`, text: value })
      continue
    }
    collectCopyStrings(value, `${path}.${key}`, found)
  }
}

beforeAll(async () => {
  const { publicRouter } = await import("@/routers/public")
  const {
    publicSpecGenerateOptions,
    withChannelApiTokenSecurity,
    withMcpHitlPolicy,
  } = await import("@/lib/orpc/public-spec")

  const generator = new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  })

  const spec = withMcpHitlPolicy(
    withChannelApiTokenSecurity(
      await generator.generate(
        publicRouter,
        publicSpecGenerateOptions("public-spec-operations.test"),
      ),
    ),
  )
  if (process.env.MCP_EVAL_SPEC_OUTPUT) {
    await mkdir(dirname(process.env.MCP_EVAL_SPEC_OUTPUT), { recursive: true })
    await writeFile(
      process.env.MCP_EVAL_SPEC_OUTPUT,
      JSON.stringify(spec, null, 2),
      "utf8",
    )
  }

  componentSchemas = (spec.components?.schemas ?? {}) as Record<string, unknown>
  specDocument = spec

  operations = []
  responseSchemasByOperationId = {}
  requestSchemasByOperationId = {}
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(
      methods as Record<string, unknown>,
    )) {
      const op = operation as {
        description?: string
        operationId?: string
        summary?: string
        tags?: string[]
        security?: Record<string, string[]>[]
        parameters?: Array<{
          description?: string
          name: string
          schema?: JsonSchema
        }>
        requestBody?: {
          content?: Record<string, { schema?: unknown }>
        }
        responses?: Record<
          string,
          { content?: Record<string, { schema?: unknown }> }
        >
      }
      if (!op.operationId) {
        continue
      }
      const bodySchema = op.requestBody?.content?.["application/json"]?.schema
      operations.push({
        bodySchema: bodySchema
          ? (simplifyComposedObjectJsonSchemasAndRefs(
              bodySchema as JSONSchema,
              spec,
            ) as JsonSchema)
          : undefined,
        description: op.description,
        operationId: op.operationId,
        method: method.toUpperCase(),
        parameters: op.parameters ?? [],
        path,
        tags: op.tags ?? [],
        summary: op.summary,
        security: op.security,
        responseStatuses: Object.keys(op.responses ?? {}),
      })

      const successResponse = Object.entries(op.responses ?? {}).find(
        ([status]) => status.startsWith("2"),
      )?.[1]
      const responseSchema =
        successResponse?.content?.["application/json"]?.schema
      if (responseSchema) {
        responseSchemasByOperationId[op.operationId] = responseSchema
      }

      const requestSchemas: unknown[] = []
      for (const param of op.parameters ?? []) {
        if (param.schema) {
          requestSchemas.push(param.schema)
        }
      }
      const requestBodySchema =
        op.requestBody?.content?.["application/json"]?.schema
      if (requestBodySchema) {
        requestSchemas.push(requestBodySchema)
      }
      if (requestSchemas.length > 0) {
        requestSchemasByOperationId[op.operationId] = requestSchemas
      }
    }
  }

  operations.sort((a, b) => a.operationId.localeCompare(b.operationId))
}, 120_000)

const NON_ALPHANUMERIC_PATTERN = /[^a-z0-9]+/
const SUMMARY_STARTS_UPPERCASE_PATTERN = /^[A-Z]/

// Public API summaries are article-free imperative phrases: no `a`/`an`/`the`,
// no possessive `'s`, and no `by id`/`by identifier` suffix (the path already
// says how the resource is addressed). `by name` stays legal — it is what
// distinguishes `contacts.addTagsByName` from `contacts.addTags`.
const SUMMARY_ARTICLE_PATTERN = /\b(?:an?|the)\b/i
const SUMMARY_POSSESSIVE_PATTERN = /'s\b/
const SUMMARY_BY_ID_PATTERN = /\bby (?:id|identifier)\b/i
const normalizeDescriptionPhrase = (value: string): string => {
  const [firstToken = "", ...remainingTokens] = value
    .toLowerCase()
    .split(NON_ALPHANUMERIC_PATTERN)
    .filter(Boolean)
  const normalizedFirstToken = firstToken.endsWith("s")
    ? firstToken.slice(0, -1)
    : firstToken
  return [normalizedFirstToken, ...remainingTokens].join("")
}

const hasDescribedComposedBranches = (schema: JsonSchema): boolean =>
  (["allOf", "anyOf", "oneOf"] as const).some((combinator) => {
    const branches = schema[combinator]
    return (
      branches !== undefined &&
      branches.length > 0 &&
      branches.every((branch) => Boolean(branch.description))
    )
  })

const PATH_PARAM_ID_SUFFIX_PATTERN = /^[a-z][A-Za-z0-9]*Id$/
const PATH_PARAM_SHAPE_PATTERN = /^[a-z][A-Za-z0-9]*$/
const TRAILING_PATH_PARAM_PATTERN = /\{[^}]+\}$/

describe("public API spec — operation naming guard", () => {
  // Pins the MCP tool name / operationId surface. A diff here is a
  // deliberate, breaking rename of the public API surface — update the
  // snapshot only when that rename is intentional.
  test("operation list (operationId, method, path) matches the committed snapshot", () => {
    expect(
      operations.map(({ operationId, method, path }) => ({
        operationId,
        method,
        path,
      })),
    ).toMatchSnapshot()
  })

  test("every operationId is resource.verb — never the legacy workspace-token/api suffix", () => {
    for (const { operationId } of operations) {
      expect(operationId).not.toMatch(LEGACY_WORKSPACE_TOKEN_PATTERN)
      expect(operationId).not.toMatch(LEGACY_API_SUFFIX_PATTERN)
    }
  })

  test("every procedure whose idempotent replay redacts the url is a real operation", () => {
    const operationIds = new Set(operations.map((op) => op.operationId))
    const unknown = [...ONE_TIME_URL_PROCEDURES].filter(
      (procedurePath) => !operationIds.has(procedurePath),
    )

    expect(unknown).toEqual([])
  })

  test("every operation has a summary", () => {
    const missingSummary = operations
      .filter((op) => !op.summary)
      .map((op) => op.operationId)

    expect(missingSummary).toEqual([])
  })

  test("every operation has a description", () => {
    const missingDescriptions = operations
      .filter((operation) => !operation.description)
      .map((operation) => operation.operationId)

    expect(missingDescriptions).toEqual([])
  })

  test("every operation has a tag", () => {
    const missingTags = operations
      .filter((operation) => operation.tags.length === 0)
      .map((operation) => operation.operationId)

    expect(missingTags).toEqual([])
  })

  test("every summary follows the public API house style", () => {
    const invalidSummaries = operations.flatMap((operation) => {
      const summary = operation.summary
      if (!summary) {
        return operation.operationId
      }

      const isInvalid =
        summary.length > 60 ||
        summary.endsWith(".") ||
        summary.includes(" — ") ||
        summary.includes(". ") ||
        !SUMMARY_STARTS_UPPERCASE_PATTERN.test(summary) ||
        SUMMARY_ARTICLE_PATTERN.test(summary) ||
        SUMMARY_POSSESSIVE_PATTERN.test(summary) ||
        SUMMARY_BY_ID_PATTERN.test(summary)
      return isInvalid ? operation.operationId : []
    })

    expect(invalidSummaries).toEqual([])
  })

  test("every present description is useful and non-redundant", () => {
    const invalidDescriptions = operations.flatMap((operation) => {
      const description = operation.description
      if (!description) {
        return []
      }

      const duplicatesSummary = normalizeDescriptionPhrase(
        description,
      ).startsWith(normalizeDescriptionPhrase(operation.summary ?? ""))
      const isInvalid = description.length < 50 || duplicatesSummary
      return isInvalid ? operation.operationId : []
    })
    expect(invalidDescriptions).toEqual([])
  })

  test("every top-level input field has a description", () => {
    const missingInputDescriptions = operations.flatMap((operation) => {
      const missingParameters = operation.parameters
        .filter(
          (parameter) =>
            !(parameter.description || parameter.schema?.description),
        )
        .map((parameter) => `${operation.operationId}.${parameter.name}`)

      const bodySchema = operation.bodySchema
      if (!bodySchema) {
        return missingParameters
      }
      if (bodySchema.type !== "object") {
        return [...missingParameters, `${operation.operationId}.<body>`]
      }

      const missingBodyFields = Object.entries(bodySchema.properties ?? {})
        .filter(
          ([, property]) =>
            !(property.description || hasDescribedComposedBranches(property)),
        )
        .map(([name]) => `${operation.operationId}.${name}`)

      return [...missingParameters, ...missingBodyFields]
    })

    expect(missingInputDescriptions).toEqual([])
  })

  test("broadcast sendRatePerMinute documents the trial Messenger default and cap", () => {
    const createBroadcast = operations.find(
      (operation) => operation.operationId === "broadcasts.create",
    )

    expect(
      createBroadcast?.bodySchema?.properties?.sendRatePerMinute?.description,
    ).toBe(
      "Maximum recipients handed off per dispatch minute (1-1000). Omit to use your plan's default (500; Messenger broadcasts on a trial plan use and cap at 60).",
    )
  })

  test("broadcast schedule and resume document editable send rates", () => {
    const schedule = operations.find(
      (operation) => operation.operationId === "broadcasts.schedule",
    )
    const resume = operations.find(
      (operation) => operation.operationId === "broadcasts.resume",
    )
    const description =
      "Maximum recipients handed off per dispatch minute (1-1000). Omit to keep the stored rate; null clears it."

    expect(
      schedule?.bodySchema?.properties?.sendRatePerMinute?.description,
    ).toBe(description)
    expect(resume?.bodySchema?.properties?.sendRatePerMinute?.description).toBe(
      description,
    )
  })

  test("every /v1/channels/api/* operation requires only the channel token scheme", () => {
    const channelOps = operations.filter((op) =>
      op.path.startsWith("/v1/channels/api/"),
    )

    expect(channelOps.length).toBeGreaterThan(0)
    for (const op of channelOps) {
      expect(op.security).toEqual([{ channelApiToken: [] }])
    }
  })

  test("every non-channel operation requires only workspace-token schemes, except the mobile-only and account-only ones", () => {
    // The `/v1/me` surface and the realtime connect token only work with a
    // native mobile app access token (a workspace API token or MCP token has no
    // member identity there), so they declare that scheme and the CLI/MCP
    // loaders skip them.
    const mobileOnlyPaths = new Set([
      "/v1/me",
      "/v1/me/workspaces",
      "/v1/me/workspaces/default",
      "/v1/me/device-tokens",
      "/v1/me/password",
      "/v1/me/web-handoff",
      "/v1/realtime/connect-token",
    ])
    const nonChannelOps = operations.filter(
      (op) => !op.path.startsWith("/v1/channels/api/"),
    )

    expect(nonChannelOps.length).toBeGreaterThan(0)
    for (const op of nonChannelOps) {
      if (mobileOnlyPaths.has(op.path)) {
        expect(op.security).toEqual([{ mobileAppToken: [] }])
      } else if (
        op.path === "/v1/workspaces" ||
        op.path.startsWith("/v1/workspaces/") ||
        op.path.startsWith("/v1/account-ai-credit-usage/") ||
        op.path.startsWith("/v1/white-label/")
      ) {
        // Account-level: only an account API token acts for an account.
        expect(op.security).toEqual([{ accountApiToken: [] }])
      } else {
        expect(op.security).toBeUndefined()
      }
    }
  })

  test("AI credit reports expose account operations only", () => {
    expect(
      operations.filter((op) => op.path.startsWith("/v1/ai-credit-usage")),
    ).toEqual([])
    expect(
      operations
        .filter((op) => op.path.startsWith("/v1/account-ai-credit-usage/"))
        .map((op) => op.operationId)
        .sort(),
    ).toEqual([
      "accountAiCreditUsage.exportTransactions",
      "accountAiCreditUsage.getBalance",
      "accountAiCreditUsage.getOverview",
      "accountAiCreditUsage.getTransaction",
      "accountAiCreditUsage.listTransactions",
      "accountAiCreditUsage.listWorkspaces",
    ])
  })

  test("no public operation response schema leaks workspaceId", () => {
    // Add a commented, explicit exception list here ONLY if you find a
    // legitimate need after auditing all operations — do not add exceptions
    // preemptively.
    const ALLOWED_WORKSPACE_ID_OPERATIONS = new Set<string>([
      // Payer reports deliberately include snapshot workspace IDs so callers
      // can filter allocations, including deleted/transferred workspaces.
      // These operations constrain tenant + payer; current names are masked
      // unless the payer still owns the workspace (ai-credit-usage-api tests).
      "accountAiCreditUsage.listWorkspaces",
      "accountAiCreditUsage.getOverview",
      "accountAiCreditUsage.listTransactions",
      "accountAiCreditUsage.getTransaction",

      // `channels.me` legitimately echoes the authenticated token's own
      // workspace/inbox identity — that IS the endpoint's purpose.
      "channels.me",
      // `token.get` legitimately echoes the calling token's own workspace
      // id, permission, and scopes — that IS the endpoint's purpose (token
      // introspection), same rationale as `channels.me`.
      "token.get",

      // Pre-existing leaks, confirmed present on `main` before the analytics
      // router this test was strengthened for (verified via a clean
      // `main` worktree — none of these are touched by that change).
      // Each response schema below includes `workspaceId` somewhere in its
      // shape (often via a shared internal row schema reused as-is for the
      // public response). This is a real minor information leak (the
      // workspace's own id, not another tenant's), not a cross-tenant
      // authorization bug, but it should still be cleaned up — tracked as
      // follow-up work, out of scope for the analytics router PR that
      // tightened this test from a 3-operation allow-list to a full sweep.
      // Fix per operation by `.omit({ workspaceId: true })`-ing the
      // offending row schema in that feature's `schema/public.ts`, mirroring
      // how `apps/builder/src/features/analytics/schema/public.ts` does it.
      "aiAgents.list",
      "contacts.list",
      "contacts.create",
      "contacts.get",
      "contacts.upsert",
      "contacts.listMessages",
      "contacts.getMessage",
      "contacts.refreshProfile",
      // `contacts.search` (POST-body variant of `contacts.list`) and the
      // deprecated `contacts.findByCustomField` share its response schema —
      // same pre-existing leak, not new.
      "contacts.search",
      "contacts.findByCustomField",
      "conversations.list",
      "coupons.listTopics",
      "coupons.createTopic",
      "coupons.getTopic",
      "coupons.updateTopic",
      "coupons.deleteTopic",
      "coupons.archiveTopic",
      "coupons.unarchiveTopic",
      "coupons.listCoupons",
      "coupons.issueCoupon",
      "coupons.markCouponUsed",
      "errorLogs.list",
      "folders.list",
      "folders.create",
      "folders.update",
      "inboxTeams.list",
      "products.list",
      "products.create",
      "products.get",
      "reflinks.get",
      "savedReplies.list",
      "sequences.list",
      "sequences.get",
      "triggers.list",
      "webhooks.create",
      "workspaceMembers.list",
      "workspaceMembers.get",

      // Same pre-existing-shared-resource-schema leak pattern as above,
      // introduced by the automation public API (flows, triggers, keywords,
      // ai-agents, ai-mcp-servers, ai-functions, ai-files, reflinks) — each
      // of these reuses a resource schema shared with private (non-public)
      // callers, so `workspaceId` can't be omitted from the shared schema
      // without breaking those callers. Fix per operation by giving the
      // public router its own `.omit({ workspaceId: true })` output schema,
      // mirroring `apps/builder/src/features/analytics/schema/public.ts`.
      "aiAgents.create",
      "aiAgents.get",
      "aiAgents.update",
      "aiMcpServers.list",
      "aiMcpServers.create",
      "aiMcpServers.get",
      "aiMcpServers.update",
      "aiFunctions.list",
      "aiFunctions.create",
      "aiFunctions.get",
      "aiFunctions.update",
      "aiFiles.list",
      "aiFiles.create",
      "aiFiles.get",
      "flows.get",
      "flows.versions",
      "reflinks.list",
      "reflinks.create",
      "reflinks.update",
      "triggers.create",
      "triggers.get",
      "triggers.update",
      "triggers.updateSettings",

      // Same pre-existing-shared-resource-schema leak pattern as above,
      // introduced by completing the `inbox` scope's public surface (see
      // the "Scope notes" section in docs/developer/workspace-api-tokens.md).
      // `conversations.get` reuses `listConversationsItemResource`, the same
      // shared shape `conversations.list` already leaks through above.
      // `inboxTeams.*`/`savedReplies.*` reuse `inboxTeamResource`/
      // `savedReplyResource`, the same shapes `inboxTeams.list`/
      // `savedReplies.list` already leak through above. `messages.*` reuses
      // `messageResourceWithRelations`, shared with the private message API
      // and with the already-public `contacts.listMessages`/`getMessage`.
      "conversations.get",
      "inboxTeams.create",
      "inboxTeams.get",
      "inboxTeams.update",
      "inboxTeams.addMembers",
      "inboxTeams.removeMembers",
      "messages.list",
      "messages.create",
      "messages.get",
      // `reviews.reply` returns the queued reply as `messageResourceWithRelations`.
      "reviews.reply",
      "savedReplies.create",
      "savedReplies.get",
      "savedReplies.update",
    ])

    const leaking = Object.entries(responseSchemasByOperationId)
      .filter(
        ([operationId]) => !ALLOWED_WORKSPACE_ID_OPERATIONS.has(operationId),
      )
      .filter(([, schema]) => {
        const keys = new Set<string>()
        collectSchemaPropertyKeys(schema, componentSchemas, keys, new Set())
        return keys.has("workspaceId")
      })
      .map(([operationId]) => operationId)

    expect(leaking).toEqual([])
  })

  test("no public operation request schema accepts a client-supplied workspaceId", () => {
    // A route that *accepts* workspaceId is the actual cross-tenant vector —
    // strictly worse than echoing one back in a response. Every
    // `schema/public.ts` is expected to `.omit({ workspaceId: true })`; this
    // is a full sweep, not a spot-check, so it should never need exceptions.
    const leaking = Object.entries(requestSchemasByOperationId)
      .filter(([, schemas]) =>
        schemas.some((schema) => {
          const keys = new Set<string>()
          collectSchemaPropertyKeys(schema, componentSchemas, keys, new Set())
          return keys.has("workspaceId")
        }),
      )
      .map(([operationId]) => operationId)

    expect(leaking).toEqual([])
  })

  // A path parameter name must say what it addresses. `id`/`idOrName` for
  // the operation's own resource, `identifier` for the flexible
  // id/email/phone contact address, a handful of domain nouns that are
  // resources in their own right (`channel`, `provider`, `worksheetName`),
  // or `<noun>Id` for a parent/related resource addressed by a different
  // noun than the operation's own (e.g. `conversationId` on a message
  // route). `operationId` is banned outright: it collides with the
  // OpenAPI/MCP/CLI concept those same tools use to name the operation
  // itself, which is exactly how `ads.retryCampaign` et al. used to read as
  // "retry the operation-id" instead of "retry the messaging ad".
  const ALLOWED_BARE_PATH_PARAM_NAMES = new Set([
    "channel",
    // `conversionDestinations.get`: the key `conversionDestinations.list` returns.
    "destinationKey",
    "id",
    "identifier",
    "idOrName",
    "provider",
    "worksheetName",
  ])

  test("every path parameter name says what it addresses", () => {
    const invalidPathParams = operations.flatMap((operation) => {
      const names = operation.parameters
        .filter((parameter) => operation.path.includes(`{${parameter.name}}`))
        .map((parameter) => parameter.name)

      return names
        .filter(
          (name) =>
            name === "operationId" ||
            !PATH_PARAM_SHAPE_PATTERN.test(name) ||
            !(
              ALLOWED_BARE_PATH_PARAM_NAMES.has(name) ||
              PATH_PARAM_ID_SUFFIX_PATTERN.test(name)
            ),
        )
        .map((name) => `${operation.operationId}.${name}`)
    })

    expect(invalidPathParams).toEqual([])
  })

  // House rule (docs/developer/workspace-api-tokens.md, "PUT vs. PATCH on a
  // resource's own id"): PUT replaces a resource wholesale (body has
  // required fields — omitting one would leave the resource in an undefined
  // state), PATCH merges a partial change (every body field optional).
  // Scoped to routes whose last path segment is the resource's own id/name
  // placeholder — a sub-resource setter like `/{id}/enabled` or a
  // collection route like `/v1/bot-fields` doesn't address "the whole
  // resource" the same way, so the rule doesn't apply there; both are
  // already excluded by the trailing-path-param check.
  //
  // Blind spot this mechanical check cannot see (see the doc section above
  // for the full explanation): a zod `.default(...)` field drops out of
  // `required` exactly like a genuinely optional one, so a PUT can pass this
  // guard while still silently wiping every defaulted field a caller omits.
  // Checking that requires reading the handler, not the generated schema.

  // Deprecated back-compat aliases for a route that flipped PUT→PATCH
  // during the public-API consolidation: the alias keeps the OLD method
  // (PUT) on the SAME merge-style handler as its PATCH canonical sibling —
  // it never had "replace everything" semantics even when it was the only
  // spelling, so it fails this house rule by construction, not by mistake.
  const DEPRECATED_METHOD_FLIP_ALIASES = new Set<string>([
    "ads.updateRuleLegacy",
    "contacts.updateLegacy",
    "tags.updateLegacy",
  ])

  test("every PUT/PATCH addressing a resource by its trailing path id matches its body's required-ness", () => {
    const resourceAddressedMutations = operations.filter(
      (op) =>
        (op.method === "PUT" || op.method === "PATCH") &&
        TRAILING_PATH_PARAM_PATTERN.test(op.path) &&
        !DEPRECATED_METHOD_FLIP_ALIASES.has(op.operationId),
    )

    expect(resourceAddressedMutations.length).toBeGreaterThan(0)

    const mismatched = resourceAddressedMutations
      .filter((op) => {
        const hasRequiredBodyField = (op.bodySchema?.required?.length ?? 0) > 0
        return op.method === "PATCH"
          ? hasRequiredBodyField
          : !hasRequiredBodyField
      })
      .map((op) => op.operationId)

    expect(mismatched).toEqual([])
  })
})

describe("public API spec — messages.create attachments", () => {
  // The CLI sends a flag as JSON only when its schema is a plain array (or
  // anyOf/oneOf), and API users should not see "must be absent" fields.
  test("lists `attachments` as one plain array and no must-be-absent fields", () => {
    const body = operations.find(
      (operation) => operation.operationId === "messages.create",
    )?.bodySchema
    expect(body?.properties?.attachments?.type).toBe("array")
    expect(body?.properties?.attachments?.allOf).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain("Must be absent")
  })
})

describe("public API spec — white-label safety", () => {
  // White-label deployments serve this document to their own customers under
  // their own brand (the tenant name supplies `info.title` in
  // apps/builder/src/app/api/public-spec.json/route.ts). Copy that hardcodes
  // the product name cannot be rebranded and leaks through the Scalar docs,
  // the CLI, and every generated MCP tool description.
  test("no summary or description hardcodes the product name", () => {
    const found: Array<{ path: string; text: string }> = []
    collectCopyStrings(specDocument, "$", found)

    expect(found.filter(({ text }) => PRODUCT_NAME_PATTERN.test(text))).toEqual(
      [],
    )
  })
})

const PATH_PARAM_PATTERN = /\{[^}]+\}/

describe("public API spec — error response coverage", () => {
  const COMMON_ERROR_STATUSES = ["400", "401", "403", "429", "500"]

  // `channels.me` has no `.input()` and no possible business-logic failure —
  // it echoes the authenticated token's identity — so it legitimately has no
  // 400 (business error) or 422 (validation error) case.
  const NO_400_OPERATION_IDS = new Set(["channels.me"])

  test("every operation documents the shared 400/401/403/429/500 errors", () => {
    const missing = operations
      .filter((op) => !NO_400_OPERATION_IDS.has(op.operationId))
      .filter((op) =>
        COMMON_ERROR_STATUSES.some(
          (status) => !op.responseStatuses.includes(status),
        ),
      )
      .map((op) => op.operationId)

    expect(missing).toEqual([])
  })

  test("every DELETE, PUT/PATCH, and GET-by-id operation documents 404", () => {
    const shouldDocument404 = operations.filter(
      (op) =>
        op.method === "DELETE" ||
        op.method === "PUT" ||
        op.method === "PATCH" ||
        (op.method === "GET" && PATH_PARAM_PATTERN.test(op.path)),
    )

    expect(shouldDocument404.length).toBeGreaterThan(0)

    const missing404 = shouldDocument404
      .filter((op) => !op.responseStatuses.includes("404"))
      .map((op) => op.operationId)

    expect(missing404).toEqual([])
  })

  // A route with no `.output(...)` schema serializes to this exact
  // "unknown value" JSON Schema shape (oRPC/Zod's representation of `any`),
  // distinct from every real response schema (which always declares a type
  // or a real union of typed alternatives).
  const isUndeclaredBodySchema = (schema: unknown): boolean =>
    JSON.stringify(schema) === JSON.stringify({ anyOf: [{}, { not: {} }] })

  test("every operation with no declared response body documents successStatus: 204", () => {
    const bodyless = operations.filter((op) =>
      isUndeclaredBodySchema(responseSchemasByOperationId[op.operationId]),
    )

    expect(bodyless.length).toBeGreaterThan(0)

    const wrongStatus = bodyless
      .filter((op) => {
        const successStatuses = op.responseStatuses.filter((status) =>
          status.startsWith("2"),
        )
        return !(successStatuses.length === 1 && successStatuses[0] === "204")
      })
      .map((op) => op.operationId)

    expect(wrongStatus).toEqual([])
  })

  // Mirrors `toSnakeCase` in apps/mcp-server/src/openapi-loader.ts — kept in
  // sync manually rather than imported, since apps/builder has no dependency
  // on chatbotx-mcp. If that implementation changes, update this too.
  const toSnakeCase = (str: string): string =>
    str
      .replace(/([A-Z]{2,})(?=[A-Z][a-z]|$)/g, "_$1")
      .replace(/([a-z\d])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .replace(/[.\-\s]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")

  test("operationIds are injective after MCP's snake_case conversion — a collision leaves one tool permanently unreachable", () => {
    const snakeCased = operations.map((op) => toSnakeCase(op.operationId))
    const seen = new Map<string, string[]>()
    for (const [index, name] of snakeCased.entries()) {
      const operationId = operations[index]?.operationId ?? ""
      const existing = seen.get(name)
      if (existing) {
        existing.push(operationId)
      } else {
        seen.set(name, [operationId])
      }
    }

    const collisions = [...seen.entries()].filter(
      ([, operationIds]) => operationIds.length > 1,
    )

    expect(collisions).toEqual([])
    expect(new Set(snakeCased).size).toBe(operations.length)
  })

  test("every POST/PUT/PATCH operation documents 422", () => {
    const bodyMethods = operations.filter(
      (op) =>
        op.method === "POST" || op.method === "PUT" || op.method === "PATCH",
    )

    expect(bodyMethods.length).toBeGreaterThan(0)

    const missing422 = bodyMethods
      .filter((op) => !op.responseStatuses.includes("422"))
      .map((op) => op.operationId)

    expect(missing422).toEqual([])
  })

  // oRPC only maps non-path input into query parameters for GET
  // (@orpc/openapi's `OpenAPIGenerator`); every other method — including
  // DELETE — gets a `requestBody`. The MCP/CLI clients used to silently
  // drop the body on DELETE (`NO_BODY_METHODS` in
  // `execute-tool.ts`/`dynamic-executor.ts` included DELETE), which made
  // any DELETE operation with declared body fields permanently
  // uncallable — or, for a field with a default, silently unoverridable —
  // through either client even though its schema advertised it. That is
  // fixed now, but a DELETE route should still only carry a body when it
  // genuinely needs one to address or disambiguate the resource — pin the
  // exact set so a new one is a deliberate, reviewed addition, not a
  // silent trap for callers of a client that regresses this fix.
  //
  // `contacts.removeTags` (`tagIds`), `contacts.unsubscribeSequences`
  // (`sequenceIds`), and `inboxTeams.removeMembers` (`userIds`) each remove
  // a caller-chosen subset of a collection. `keywords.delete` (`type`,
  // defaulted to "inbound") and `messages.delete` (`createdAt`, required to
  // locate a message in sharded storage — the comment in
  // `messages/schema/public.ts` claiming DELETE maps this to a query
  // parameter was wrong for this oRPC version) turned up only once this
  // guard's filter ran against the real generated spec, which is exactly
  // the "signal" this guard exists to catch: both were silently broken (or
  // silently limited to the default) by the same dropped-DELETE-body bug
  // this change fixes. `miniApps.delete` (`deleteWhatsappFlows`, defaulted
  // to false) opts into also removing the Mini App's Flows on Meta.
  // `pipelines.deleteStage` (`moveItemsToStageId`, optional) moves the stage's
  // items to another stage before deleting it instead of deleting them.
  // `me.unregisterDeviceToken` (`token`) names which of the user's push tokens
  // to remove; a push token has no path id and the value is opaque.
  // `channelPostManagement.deleteComment` (`createdAt`) locates the comment in
  // sharded message storage, the same reason as `messages.delete`.
  // `ads.deleteEntity` (`network`, `level`, `previewToken`): an ad network's id
  // alone does not say which network or level it is (ids repeat across
  // networks), and the delete is final, so the object is named in full and the
  // one-use token of `ads.previewDeleteEntity` travels with it.
  // `messengerTemplates.deleteContentSet` (`name`, `targets`) names the
  // set to delete and the subset of Pages' copies to delete it from.
  test("DELETE operations with a request body are exactly the reviewed set", () => {
    const deletesWithBody = operations
      .filter((op) => op.method === "DELETE" && op.bodySchema)
      .map((op) => op.operationId)
      .sort()

    expect(deletesWithBody).toEqual([
      "ads.deleteEntity",
      "channelPostManagement.deleteComment",
      "contacts.removeTags",
      "contacts.removeTagsByName",
      "contacts.unsubscribeSequences",
      "decisionProfiles.deleteMany",
      "inboxTeams.removeMembers",
      "keywords.delete",
      "me.delete",
      "me.unregisterDeviceToken",
      "messages.delete",
      "messengerTemplates.deleteContentSet",
      "miniApps.delete",
      "pipelines.deleteStage",
    ])
  })
})

describe("public API spec — pipeline manual item order", () => {
  const operation = (operationId: string) =>
    operations.find((op) => op.operationId === operationId)

  test("pipelines.moveItem documents the three placement fields", () => {
    const body = operation("pipelines.moveItem")?.bodySchema
    const properties = body?.properties ?? {}

    expect(Object.keys(properties)).toEqual(
      expect.arrayContaining(["beforeItemId", "afterItemId", "placement"]),
    )
    expect(body?.required ?? []).not.toEqual(
      expect.arrayContaining(["beforeItemId", "afterItemId", "placement"]),
    )
    expect(properties.beforeItemId?.description).toContain("directly above")
    expect(properties.afterItemId?.description).toContain("directly below")
    expect(properties.placement?.description).toContain("`top` or `bottom`")
    expect(properties.placement?.enum).toEqual(["top", "bottom"])
  })

  test("pipelines.moveItem says it reorders and lists its errors", () => {
    const description = operation("pipelines.moveItem")?.description ?? ""

    expect(operation("pipelines.moveItem")?.summary).toBe(
      "Move or reorder item",
    )
    for (const phrase of [
      "422",
      "stageBusy",
      "conflict",
      "does nothing",
      "lower position",
    ]) {
      expect(description.toLowerCase()).toContain(phrase.toLowerCase())
    }
  })

  test("pipelines.listItems documents the manual sort and its stage rule", () => {
    const description = operation("pipelines.listItems")?.description ?? ""
    const sort = operation("pipelines.listItems")?.parameters.find(
      (param) => param.name === "sort",
    )

    expect(description).toContain("sort=manual")
    expect(description).toContain("stageId")
    expect(sort?.schema?.enum).toContain("manual")
    expect(sort?.description ?? sort?.schema?.description).toContain("stageId")
    const direction = operation("pipelines.listItems")?.parameters.find(
      (param) => param.name === "direction",
    )
    expect(direction?.schema).not.toHaveProperty("default")
    expect(direction?.description ?? direction?.schema?.description).toContain(
      "`asc` for `sort=manual`",
    )
  })

  test("the item resource exposes position", () => {
    const schema = responseSchemasByOperationId["pipelines.moveItem"] as {
      properties?: Record<string, { type?: string; description?: string }>
    }

    expect(schema.properties?.position?.type).toBe("number")
    expect(schema.properties?.position?.description).toContain("moveItem")
  })
})

describe("public API spec — contact full name", () => {
  const keysOf = (schemas: unknown[]) => {
    const keys = new Set<string>()
    for (const schema of schemas) {
      collectSchemaPropertyKeys(schema, componentSchemas, keys, new Set())
    }
    return keys
  }

  test.each([
    "contacts.get",
    "contacts.list",
    "contacts.search",
    "contacts.create",
    "contacts.upsert",
    "contacts.refreshProfile",
    "conversations.list",
    "conversations.get",
  ])("%s never returns the stored full-name text, only fullName", (operationId) => {
    const keys = keysOf([responseSchemasByOperationId[operationId]])

    expect(keys).toContain("fullName")
    expect(keys).not.toContain("displayName")
  })

  test.each([
    "contacts.update",
    "contacts.updateLegacy",
  ])("%s declares fullName as a body property, so the CLI and MCP can send it", (operationId) => {
    const operation = operations.find(
      (item) => item.operationId === operationId,
    )
    const body = operation?.bodySchema

    expect(body?.properties?.fullName?.type).toBe("string")
    expect(body?.required ?? []).not.toContain("fullName")
  })

  test("contacts.refreshProfile does not require contactInboxId", () => {
    const operation = operations.find(
      (item) => item.operationId === "contacts.refreshProfile",
    )
    const body = operation?.bodySchema

    expect(body?.required ?? []).not.toContain("contactInboxId")
    expect(Object.keys(body?.properties ?? {})).toContain("contactInboxId")
  })
})

/**
 * The spec assertions above check only that a *status code* slot exists. That
 * cannot catch the failure this suite actually exists to prevent: a route
 * throwing an `ORPCError` whose `code` no route declares. oRPC does not fail
 * loudly there — `validateORPCError` looks the code up in the route's error
 * map and, on a miss, passes the error through with `defined: false`, so it
 * silently leaves the OpenAPI contract while still returning a status. These
 * tests read each procedure's real `errorMap` instead of the rendered spec.
 */
describe("public API spec — declared codes match what the mapper throws", () => {
  // Every code `mapKnownOrpcErrors`/`toKnownOrpcError` (`@/orpc`) or the shared
  // auth + rate-limit middlewares can throw on ANY public route, regardless of
  // that route's own resource shape. Each must come from `commonApiErrors`.
  const UNIVERSAL_CODES = [
    "UNAUTHORIZED",
    "INVALID_CHATBOT_TOKEN",
    "FORBIDDEN",
    "trialExpired",
    "macLimitReached",
    // Thrown by oRPC's own input-schema rejection, remapped from the raw
    // `BAD_REQUEST` — so it applies to every route with an `.input()`.
    "invalidRequestData",
    // Thrown by `validationException` in @chatbotx.io/business.
    "validation",
    // Default code of a `ChatbotXException` thrown without one.
    "systemError",
    "tooManyRequests",
    "INTERNAL_SERVER_ERROR",
  ]

  type ProcedureErrorMap = {
    path: string
    routePath: string
    method: string
    codes: string[]
    statuses: Record<string, number | undefined>
    /** Codes whose declaration carries a `data` schema (so the spec documents it). */
    structuredCodes: string[]
  }

  function collectErrorMaps(
    node: unknown,
    path: string[],
    out: ProcedureErrorMap[],
  ): void {
    if (!node || typeof node !== "object") {
      return
    }
    const def = (
      node as Record<
        string,
        { errorMap?: object; route?: { method?: string; path?: string } }
      >
    )["~orpc"]
    if (def?.errorMap) {
      out.push({
        path: path.join("."),
        routePath: def.route?.path ?? "",
        method: (def.route?.method ?? "POST").toUpperCase(),
        codes: Object.keys(def.errorMap),
        statuses: Object.fromEntries(
          Object.entries(
            def.errorMap as Record<string, { status?: number }>,
          ).map(([code, entry]) => [code, entry?.status]),
        ),
        structuredCodes: Object.entries(
          def.errorMap as Record<string, { data?: unknown }>,
        )
          .filter(([, entry]) => entry?.data !== undefined)
          .map(([code]) => code),
      })
      return
    }
    for (const [key, child] of Object.entries(node)) {
      collectErrorMaps(child, [...path, key], out)
    }
  }

  let procedures: ProcedureErrorMap[]

  beforeAll(async () => {
    const { publicRouter } = await import("@/routers/public")
    procedures = []
    collectErrorMaps(publicRouter, [], procedures)
  })

  test("every public procedure declares the universal error codes", () => {
    expect(procedures.length).toBeGreaterThan(0)

    const missing = procedures
      .map((proc) => ({
        path: proc.path,
        absent: UNIVERSAL_CODES.filter((code) => !proc.codes.includes(code)),
      }))
      .filter((entry) => entry.absent.length > 0)

    expect(missing).toEqual([])
  })

  test("only write procedures declare idempotency error codes", () => {
    const idempotencyCodes = [
      "idempotencyKeyInvalid",
      "idempotencyKeyReused",
      "idempotencyKeyConflict",
    ]
    const writeMethods = ["POST", "PUT", "PATCH", "DELETE"]
    const writesMissingCodes = procedures
      .filter((procedure) => writeMethods.includes(procedure.method))
      .filter((procedure) => !IDEMPOTENCY_EXEMPT_PATHS.has(procedure.routePath))
      .map((procedure) => ({
        path: procedure.path,
        absent: idempotencyCodes.filter(
          (code) => !procedure.codes.includes(code),
        ),
      }))
      .filter((procedure) => procedure.absent.length > 0)
    const readsDeclaringCodes = procedures
      .filter((procedure) => ["GET", "HEAD"].includes(procedure.method))
      .map((procedure) => ({
        path: procedure.path,
        declared: idempotencyCodes.filter((code) =>
          procedure.codes.includes(code),
        ),
      }))
      .filter((procedure) => procedure.declared.length > 0)

    expect(writesMissingCodes).toEqual([])
    expect(readsDeclaringCodes).toEqual([])
  })

  test("no procedure re-declares a code commonApiErrors already provides", async () => {
    const { commonApiErrors, possibleErrorsOnFindingResource } = await import(
      "@/lib/orpc/orpc-error-helper"
    )
    const shared = new Set(Object.keys(commonApiErrors))

    // Sanity-check the sets really are disjoint at the source, so a future
    // edit that moves a code back into a per-router set fails here first.
    for (const code of Object.keys(possibleErrorsOnFindingResource)) {
      expect(shared.has(code)).toBe(false)
    }

    // Each procedure's codes = commonApiErrors + its own set, with no overlap,
    // so the total is exactly the sum. A duplicate would shrink the key count.
    const duplicated = procedures.filter(
      (proc) => new Set(proc.codes).size !== proc.codes.length,
    )
    expect(duplicated).toEqual([])
  })

  // Each case pins a code the handler (or the service it calls) really throws,
  // so a refactor that drops it from the route's map is caught here.
  // Each case pins a code AND the status the handler (or the service it calls)
  // really throws: oRPC treats a declared code with a different status as
  // undefined too, so both have to match.
  test("routes declare the specific codes their services throw, with the thrown status", () => {
    const creationCodes = {
      messagingAdPageMissing: 400,
      messagingAdInstagramActorMissing: 400,
      messagingAdWhatsappPageRequired: 400,
      messagingAdWhatsappPhoneMissing: 400,
      invalidRequest: 400,
    }
    const expected: Record<string, Record<string, number>> = {
      "ads.createCampaign": {
        notFound: 404,
        messagingAdsReconnectRequired: 409,
        ...creationCodes,
      },
      "ads.retryCampaign": {
        notFound: 404,
        messagingAdNotRetryable: 409,
        messagingAdsReconnectRequired: 409,
        ...creationCodes,
      },
      "ads.publishCampaign": { notFound: 404, messagingAdNotPublishable: 409 },
      "ads.pauseCampaign": {
        notFound: 404,
        messagingAdsReconnectRequired: 409,
      },
      "ads.deleteCampaign": {
        notFound: 404,
        messagingAdsReconnectRequired: 409,
      },
      "ads.listCampaignAdAccounts": { messagingAdsReconnectRequired: 409 },
      "ads.uploadCampaignVideo": { messagingAdsReconnectRequired: 409 },
      "ads.listCampaignMessengerPages": { invalidRequest: 400 },
      "products.createMetaCatalog": {
        notFound: 404,
        metaCatalogReconnectRequired: 400,
      },
      "products.selectMetaCatalog": { metaCatalogReconnectRequired: 400 },
      "products.syncMetaCatalog": { metaCatalogReconnectRequired: 400 },
      "contacts.create": { notFound: 404, invalidCustomFieldValue: 400 },
      "contacts.upsert": { notFound: 404, phoneExists: 422 },
      "contacts.sendMessage": {
        notFound: 404,
        productMessageUnresolvable: 422,
      },
      "messages.create": { productMessageUnresolvable: 422 },
      "contacts.update": { invalidCustomFieldValue: 400 },
      "contacts.setCustomField": { invalidCustomFieldValue: 400 },
      "contacts.applyCustomFieldOperations": { invalidCustomFieldValue: 400 },
      "sequences.create": { notFound: 404 },
      "botFields.create": {
        notFound: 404,
        invalidFieldOperation: 400,
        invalidCustomFieldValue: 400,
      },
      "botFields.set": {
        invalidFieldOperation: 400,
        invalidCustomFieldValue: 400,
      },
      "botFields.setMany": { invalidFieldOperation: 400 },
      "botFields.delete": { templateAllowDeleteViolation: 400 },
    }
    const byPath = new Map(procedures.map((proc) => [proc.path, proc]))
    const wrong = Object.entries(expected).flatMap(([path, codes]) => {
      const proc = byPath.get(path)
      if (!proc) {
        return [{ path, code: "<operation not found>" }]
      }
      return Object.entries(codes)
        .filter(([code, status]) => proc.statuses[code] !== status)
        .map(([code, status]) => ({
          path,
          code,
          expected: status,
          declared: proc.statuses[code],
        }))
    })

    expect(wrong).toEqual([])
  })

  test("the API channel writes, and only they, are gated and declare a blocked workspace", async () => {
    const [
      { channelsPublicRouter },
      { API_CHANNEL_BLOCKED_MESSAGE },
      { isWorkspaceMutationMethod },
    ] = await Promise.all([
      import("@/features/integration-api/api/public"),
      import("@/lib/orpc/orpc-error-helper"),
      import("@/lib/workspace/authorize-workspace-access"),
    ])
    const declared = Object.fromEntries(
      Object.entries(channelsPublicRouter).map(([name, procedure]) => {
        const { errorMap, route } = procedure["~orpc"]
        return [
          name,
          {
            gated: isWorkspaceMutationMethod(route.method),
            error: (errorMap as Record<string, unknown>).workspaceBlocked,
          },
        ]
      }),
    )
    const write = {
      gated: true,
      error: { status: 402, message: API_CHANNEL_BLOCKED_MESSAGE },
    }

    expect(declared).toEqual({
      sendMessage: write,
      typing: write,
      markRead: write,
      deliveryStatus: write,
      me: { gated: false, error: undefined },
    })
  })

  test("sending a message documents why a product message was refused", () => {
    const byPath = new Map(procedures.map((proc) => [proc.path, proc]))
    const withoutReason = ["contacts.sendMessage", "messages.create"].filter(
      (path) =>
        !byPath
          .get(path)
          ?.structuredCodes.includes("productMessageUnresolvable"),
    )

    expect(withoutReason).toEqual([])
  })

  test("no-op routes do not promise a 404 they never return", () => {
    // `analytics.resetFlowStats` keeps `notFound`: the spec guard above requires
    // it on every DELETE; its description states that an unknown id is a no-op.
    const noOp = [
      "analytics.commentAutomationReplyStats",
      "analytics.commentAutomationUserComments",
      "analytics.commentAutomationBotReplies",
      "analytics.commentAutomationErrors",
    ]
    const byPath = new Map(procedures.map((proc) => [proc.path, proc]))
    expect(
      noOp.filter((path) => byPath.get(path)?.codes.includes("notFound")),
    ).toEqual([])
  })
})

describe("public API spec — catalog and call conditions", () => {
  // Agents build trigger and webhook conditions from this spec alone, so every
  // operation that takes conditions must offer the two catalog conditions and
  // the five call conditions, and say where a product id comes from.
  const CONDITION_OPERATIONS = [
    "triggers.update",
    "webhooks.create",
    "webhooks.update",
  ]
  const CONDITION_TYPES = [
    "shoppingCartSent",
    "userAskedAboutProduct",
    "incomingCall",
    "missedAudioCall",
    "callEnded",
    "callRecorded",
    "callTranscribed",
  ]

  test.each(
    CONDITION_OPERATIONS,
  )("%s offers every catalog and call condition", (operationId) => {
    const schema = JSON.stringify(requestSchemasByOperationId[operationId])

    expect(
      CONDITION_TYPES.filter((type) => !schema.includes(`"${type}"`)),
    ).toEqual([])
  })

  test.each(
    CONDITION_OPERATIONS,
  )("%s tells an agent where a product id comes from", (operationId) => {
    const schema = JSON.stringify(requestSchemasByOperationId[operationId])

    expect(schema).toContain("products.list")
  })
})

describe("public API spec — AI file processing runs", () => {
  test.each([
    "aiFiles.get",
    "aiFiles.create",
    "aiFiles.reindex",
  ])("%s documents the full processing run shape", (operationId) => {
    const schema = JSON.stringify(responseSchemasByOperationId[operationId])

    for (const field of [
      "processingRun",
      "chunkingOutdated",
      "chunkingConfig",
      "indexOutdated",
      "heartbeatAt",
      "stale",
      '"queued"',
      '"enqueueFailed"',
      '"fileUnreadable"',
    ]) {
      expect(schema).toContain(field)
    }
  })

  test("reindex documents coalescing", () => {
    expect(
      JSON.stringify(responseSchemasByOperationId["aiFiles.reindex"]),
    ).toContain("coalesced")
  })
})

describe("public API spec — workspace settings time format", () => {
  test("settings get and update document the timeDisplayFormat enum", () => {
    const update = operations.find(
      (op) => op.operationId === "workspaceSettings.update",
    )
    const input = update?.bodySchema?.properties?.timeDisplayFormat
    const output = (
      responseSchemasByOperationId["workspaceSettings.get"] as {
        properties?: Record<string, { enum?: string[]; description?: string }>
      }
    ).properties?.timeDisplayFormat

    expect(input?.enum).toEqual(["24-hour", "12-hour"])
    expect(update?.bodySchema?.required ?? []).not.toContain(
      "timeDisplayFormat",
    )
    expect(output?.enum).toEqual(["24-hour", "12-hour"])
    expect(output?.description).toContain("Inbox")
  })
})

describe("public API spec — filter value listings", () => {
  const parametersOf = (operationId: string) =>
    (operations.find((op) => op.operationId === operationId)?.parameters ?? [])
      .map((parameter) => parameter.name)
      .sort()

  test("every value source a contact filter field names is a public operation", () => {
    const operationIds = new Set(operations.map((op) => op.operationId))
    const missing = Object.entries(CONTACT_ACTIVITY_FILTERS).flatMap(
      ([field, config]) =>
        "valueSourceOperation" in config &&
        !operationIds.has(config.valueSourceOperation)
          ? [`${field}: ${config.valueSourceOperation}`]
          : [],
    )

    expect(missing).toEqual([])
  })

  test("website sources take a reference type, a prefix search and a cursor page", () => {
    expect(parametersOf("conversations.listWebsiteSources")).toEqual([
      "cursor",
      "perPage",
      "referenceType",
      "search",
    ])
  })

  test("referral ads take a platform and carry it in every row", () => {
    expect(parametersOf("ads.listReferralAds")).toContain("provider")
    expect(
      JSON.stringify(responseSchemasByOperationId["ads.listReferralAds"]),
    ).toContain('"provider"')
  })
})
