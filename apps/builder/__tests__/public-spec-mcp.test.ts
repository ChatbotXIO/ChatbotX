// @vitest-environment node

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { MCP_CONNECTOR_PROFILES } from "@chatbotx.io/auth/mcp-config"
import { OpenAPIGenerator } from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeAll, describe, expect, test, vi } from "vitest"
import {
  inferHitlPolicy,
  WORKSPACE_TOKEN_SECURITY_SCHEMES,
  withIdempotencyKeyHeader,
  withMcpHitlPolicy,
} from "@/lib/orpc/public-spec"
import {
  isDeleteOperation,
  POST_DELETE_PATHS,
  POST_PATHS_THAT_ARE_NOT_DELETES,
} from "@/lib/workspace/delete-operations"
import { CONNECTOR_PROFILES } from "../../mcp-server/src/oauth"
import {
  parseToolsFromSpec,
  toSnakeCase,
} from "../../mcp-server/src/openapi-loader"
import {
  CLAUDE_API_TOOLS,
  CLAUDE_EXCLUDED_TOOLS,
} from "../../mcp-server/src/profiles/claude-contract"
import {
  OPENAI_API_TOOLS,
  OPENAI_CONFIRMED_POLICIES,
  OPENAI_DEFERRED_TOOLS,
  OPENAI_EXCLUDED_TOOLS,
  OPENAI_TOOL_OVERRIDES,
} from "../../mcp-server/src/profiles/openai-contract"
import { buildOpenAiManifest } from "../../mcp-server/src/profiles/openai-manifest-builder"

// Same side-effect-free import stubs as public-spec-operations.test.ts —
// `@/routers/public` transitively boots the real db client and better-auth
// stack, neither of which this test (route metadata only) ever calls.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

type McpOperationMeta = {
  visibility?: "default" | "hidden"
  alwaysVisible?: boolean
  readOnlyHint?: boolean
  destructiveHint?: boolean
  openWorldHint?: boolean
  idempotentHint?: boolean
  hitlPolicy?:
    | "none"
    | "confirm_diff"
    | "confirm_destructive"
    | "confirm_outbound"
  deleteOperation?: boolean
  scope?: string
}

type McpSpecOperation = {
  operationId: string
  method: string
  path: string
  summary?: string
  description?: string
  security?: Record<string, string[]>[]
  "x-mcp"?: McpOperationMeta
  parameters?: { in: string; name: string }[]
  requestBody?: {
    content?: { "application/json"?: { schema?: BodySchema } }
  }
}

type BodySchema = {
  properties?: Record<string, unknown>
  allOf?: BodySchema[]
  anyOf?: BodySchema[]
  oneOf?: BodySchema[]
}

// Mirrors `resolveBodySchema` in `apps/mcp-server/src/openapi-loader.ts`:
// top-level properties, merged across allOf / anyOf / oneOf branches.
function bodyPropertyNames(schema: BodySchema | undefined): string[] {
  if (!schema) {
    return []
  }
  if (schema.properties) {
    return Object.keys(schema.properties)
  }
  const branches = [
    ...(schema.allOf ?? []),
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
  ]
  return [...new Set(branches.flatMap((b) => Object.keys(b.properties ?? {})))]
}

const sorted = (names: string[]): string[] => [...names].sort()

// Every operation whose security includes a workspace-token scheme (i.e.
// `isWorkspaceTokenOperation` in `apps/mcp-server/src/openapi-loader.ts`
// would return true for it) must carry `x-mcp.scope` — that's the signal
// `oo.spec`-wrapping `requireTokenScope` in `apps/builder/src/orpc.ts`
// actually ran. A channel-token-only or unauthenticated operation is exempt:
// it never becomes an MCP tool, so it never needs a scope.
const workspaceTokenSecuritySchemeNames = new Set(
  Object.keys(WORKSPACE_TOKEN_SECURITY_SCHEMES),
)

function isWorkspaceTokenOperation(operation: McpSpecOperation): boolean {
  if (!operation.security) {
    return true
  }
  return operation.security.some((requirement) =>
    Object.keys(requirement).some((scheme) =>
      workspaceTokenSecuritySchemeNames.has(scheme),
    ),
  )
}

// POST-only computations explicitly documented as side-effect free. Each must
// remain an intentional exception rather than becoming an accidental policy
// hole when metadata changes.
const HITL_NONE_WRITE_ALLOWLIST: Record<string, true> = {
  "aiFiles.search": true,
  "broadcasts.previewRecurrence": true,
  "channelPostManagement.exportComments": true,
  "channelPostManagement.mergeComments": true,
  "contacts.search": true,
  "flows.validate": true,
  "inboundWebhooks.previewMapping": true,
  "miniApps.validate": true,
  "templates.listLockedResources": true,
  "templates.previewDependencies": true,
}

// Guard against the default set silently growing back toward 346 — a
// deliberate cap, not a tuned performance number. Bump only alongside an
// explicit decision to add a tool to the default set (see the plan's P0.2
// table), never as a side effect of an unrelated change. Bumped 45 -> 48 when
// `connections.list`/`connections.create`/`connectionProviders.list`/
// `connectSessions.get`/`connectSessions.connectTargets` joined the default
// set so an agent can guide a user through connecting a new channel or
// integration without a `search_tools` round trip. Bumped 48 -> 52 when
// `pipelines.list`/`pipelines.listItems`/`pipelines.createItem`/
// `pipelines.moveItem` joined the default set so an agent can drive a CRM
// board without a `search_tools` round trip. Bumped 52 -> 53 when
// `postAnalytics.summary` joined it (the one post-analytics read an agent
// reaches for first; the rest stay behind `search_tools`).
const MAX_DEFAULT_VISIBLE_OPERATIONS = 53

const DOTTED_OPERATION = /`([a-zA-Z]+\.[a-zA-Z]+)`/g
const DYNAMIC_TOOL_NAMES = /search_tools|call_tool/
const BRAND = /chatbotx/i
const MCP_SERVER_ROOT = join(import.meta.dirname, "..", "..", "mcp-server")
const MCP_README_PATH = join(MCP_SERVER_ROOT, "README.md")
const MCP_README_TOOLS_HEADING = "## Available tools"
const MCP_README_PREREQUISITES_HEADING = "## Prerequisites"

function sectionBetween(
  source: string,
  startHeading: string,
  endHeading: string,
): string {
  const start = source.indexOf(startHeading)
  const end = source.indexOf(endHeading, start + startHeading.length)
  if (start === -1 || end === -1) {
    throw new Error(
      `Could not find documentation section between "${startHeading}" and "${endHeading}".`,
    )
  }
  return source.slice(start, end)
}
function mcpToolNamesFromMarkdownTable(
  source: string,
  toolColumnIndex: number,
): Set<string> {
  const toolNames = new Set<string>()
  for (const row of source.split("\n")) {
    const cell = row.split("|")[toolColumnIndex]
    if (!cell) {
      continue
    }
    for (const match of cell.matchAll(/`([^`]+)`/g)) {
      toolNames.add(match[1].replace(/[._]/g, "").toLowerCase())
    }
  }
  return toolNames
}

let operations: McpSpecOperation[]
let publicSpec: unknown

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
        publicSpecGenerateOptions("public-spec-mcp.test"),
      ),
    ),
  )

  publicSpec = spec
  operations = []
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(
      methods as Record<string, unknown>,
    )) {
      const op = operation as McpSpecOperation
      if (!op.operationId) {
        continue
      }
      operations.push({ ...op, method: method.toUpperCase(), path })
    }
  }

  operations.sort((a, b) => a.operationId.localeCompare(b.operationId))
}, 120_000)

const DELETE_LIKE_PATH = /(?:delete|remove|purge|uninstall)$/u

describe("inferHitlPolicy", () => {
  test.each([
    ["post", "contacts.unblock", "confirm_diff"],
    ["post", "broadcasts.unschedule", "confirm_diff"],
    ["post", "flows.publish", "confirm_outbound"],
    ["post", "contacts.bulkDelete", "confirm_destructive"],
    ["post", "contacts.bulkAddTags", "confirm_diff"],
    ["post", "contacts.import", "confirm_diff"],
    ["post", "messengerChannels.updateHandoverResumeFlow", "confirm_diff"],
    ["post", "broadcasts.resume", "confirm_outbound"],
    ["post", "connections.disconnect", "confirm_destructive"],
    ["post", "contacts.clearCustomFields", "confirm_destructive"],
    ["post", "conversations.archive", "confirm_destructive"],
    ["post", "conversations.unarchive", "confirm_diff"],
    ["post", "contacts.bulkSubscribeSequences", "confirm_outbound"],
  ] as const)("%s %s -> %s", (method, operationId, expected) => {
    expect(inferHitlPolicy(method, operationId, undefined)).toBe(expected)
  })

  test("keeps reads and read-only writes unguarded", () => {
    expect(inferHitlPolicy("get", "contacts.delete", undefined)).toBe("none")
    expect(inferHitlPolicy("post", "files.search", true)).toBe("none")
  })
})

describe("x-mcp.deleteOperation", () => {
  // Two of its actions delete CRM records. Listing the path as a delete would
  // move every action, reads included, to `api_delete`.
  test("the CRM test request is a write that confirms as destructive", () => {
    const operation = operations.find(
      (candidate) => candidate.operationId === "leadConnector.testRequest",
    )
    expect(operation?.["x-mcp"]?.hitlPolicy).toBe("confirm_destructive")
    expect(operation?.["x-mcp"]?.deleteOperation).toBeUndefined()
  })

  test("every DELETE and pinned POST delete carries it, nothing else does", () => {
    const wrong = operations
      .filter(
        (operation) =>
          Boolean(operation["x-mcp"]?.deleteOperation) !==
          isDeleteOperation(operation.method, operation.path),
      )
      .map((operation) => operation.operationId)
    expect(wrong).toEqual([])

    const marked = operations.filter(
      (operation) => operation["x-mcp"]?.deleteOperation === true,
    )
    expect(
      marked.filter((operation) => operation.method === "DELETE").length,
    ).toBe(
      operations.filter((operation) => operation.method === "DELETE").length,
    )
    for (const path of POST_DELETE_PATHS) {
      expect(
        marked.some(
          (operation) => operation.method === "POST" && operation.path === path,
        ),
        path,
      ).toBe(true)
    }
  })

  test("a POST path ending delete/remove/purge/uninstall is listed as a delete or as not-a-delete", () => {
    const unlisted = operations
      .filter((operation) => operation.method === "POST")
      .filter((operation) => DELETE_LIKE_PATH.test(operation.path))
      .filter(
        (operation) =>
          !(
            POST_DELETE_PATHS.has(operation.path) ||
            POST_PATHS_THAT_ARE_NOT_DELETES.has(operation.path)
          ),
      )
      .map((operation) => `${operation.method} ${operation.path}`)
    expect(unlisted).toEqual([])
  })

  test("none of CLAUDE_API_TOOLS is a delete", () => {
    const names = new Set<string>(CLAUDE_API_TOOLS)
    const deletes = operations
      .filter((operation) => operation["x-mcp"]?.deleteOperation)
      .map((operation) => operation.operationId)
      .filter((id) => names.has(toSnakeCase(id)))
    expect(deletes).toEqual([])
  })
})

describe("x-mcp.scope coverage", () => {
  test("every workspace-token operation carries x-mcp.scope", () => {
    const missingScope = operations
      .filter(isWorkspaceTokenOperation)
      .filter((op) => !op["x-mcp"]?.scope)
      .map((op) => op.operationId)

    expect(missingScope).toEqual([])
  })
})

describe("x-mcp HITL policy coverage", () => {
  test("guards every workspace-token write and marks destructive writes", () => {
    const unguardedWrites = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => !["GET", "HEAD"].includes(operation.method))
      .filter(
        (operation) =>
          !operation["x-mcp"]?.hitlPolicy ||
          operation["x-mcp"]?.hitlPolicy === "none",
      )
      .filter(
        (operation) =>
          operation["x-mcp"]?.hitlPolicy !== "none" ||
          !HITL_NONE_WRITE_ALLOWLIST[operation.operationId],
      )
      .map((operation) => operation.operationId)

    const explicitNoneWrites = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => !["GET", "HEAD"].includes(operation.method))
      .filter((operation) => operation["x-mcp"]?.hitlPolicy === "none")
      .map((operation) => operation.operationId)
      .sort()

    const unmarkedDestructiveWrites = operations
      .filter(
        (operation) =>
          operation["x-mcp"]?.hitlPolicy === "confirm_destructive" &&
          operation["x-mcp"]?.destructiveHint !== true,
      )
      .map((operation) => operation.operationId)

    expect({
      explicitNoneWrites,
      unguardedWrites,
      unmarkedDestructiveWrites,
    }).toEqual({
      explicitNoneWrites: Object.keys(HITL_NONE_WRITE_ALLOWLIST).sort(),
      unguardedWrites: [],
      unmarkedDestructiveWrites: [],
    })
  })
})

describe("x-mcp outbound policy", () => {
  test("classifies a contact send as outbound", () => {
    const operation = operations.find(
      (candidate) => candidate.operationId === "contacts.sendMessage",
    )

    expect(operation?.["x-mcp"]?.hitlPolicy).toBe("confirm_outbound")
  })

  test("pins the complete outbound operation set", () => {
    const outboundOperationIds = operations
      .filter(
        (operation) => operation["x-mcp"]?.hitlPolicy === "confirm_outbound",
      )
      .map((operation) => operation.operationId)
      .sort()

    expect(outboundOperationIds).toEqual([
      "ads.publishCampaign",
      "ads.testRule",
      "appointments.book",
      "broadcasts.resend",
      "broadcasts.resume",
      "broadcasts.schedule",
      "channels.sendMessage",
      "contacts.bulkSubscribeSequences",
      "contacts.sendFlow",
      "contacts.sendMessage",
      "contacts.subscribeSequences",
      "contacts.triggerAutoReply",
      "conversations.enableBot",
      "conversations.threadControl",
      "conversionEvents.resend",
      "conversionEvents.retry",
      "conversionEvents.send",
      "conversionEvents.startImport",
      "conversionEvents.testImportRow",
      "coupons.issueCoupon",
      "facebookMarketingMessages.campaigns.resume",
      "facebookMarketingMessages.campaigns.send",
      "flows.publish",
      "instagramChannels.sendCapiTestEvent",
      "leaderboards.publish",
      "leaderboards.triggerRewards",
      "messages.create",
      "messages.resend",
      "messages.sendWhatsappTemplate",
      "messengerChannels.sendCapiTestEvent",
      "metaBusinessAgent.addWebsite",
      "metaBusinessAgent.completeFileUpload",
      "metaBusinessAgent.connectStore",
      "metaBusinessAgent.createConnector",
      "metaBusinessAgent.createTool",
      "metaBusinessAgent.runToolTest",
      "metaBusinessAgent.sendTestMessage",
      "metaBusinessAgent.setConnectorCertificate",
      "metaBusinessAgent.setConnectorCredentials",
      "metaBusinessAgent.updateConnector",
      "metaBusinessAgent.updateTool",
      "metaBusinessAgent.updateWebsite",
      "metaCapiEvents.create",
      "miniApps.publishWhatsapp",
      "miniApps.publishWhatsappDraft",
      "miniApps.pushWhatsappDraft",
      "postFeeds.resume",
      "socialPosts.publish",
      "tiktokEvents.sendTestEvent",
      "webhooks.resendDelivery",
      "webhooks.resume",
      "whatsappChannels.sendCapiTestEvent",
      "zaloPersonal.sendFriendRequest",
    ])
  })
})

describe("OpenAI MCP profile tools (built from the live spec)", () => {
  // Built at runtime by the MCP server from the same spec; nothing committed.
  const manifest = () => buildOpenAiManifest(publicSpec)
  const toToolName = (operationId: string) =>
    operationId
      .replace(/([a-z\d])([A-Z])/g, "$1_$2")
      .replace(/\./g, "_")
      .toLowerCase()

  test("every contract operation exists in the live spec", () => {
    expect(manifest().missing).toEqual([])
    expect(manifest().tools.map((tool) => tool.name)).toEqual([
      ...OPENAI_API_TOOLS,
    ])
  })

  test("never serves deferred or excluded operations", () => {
    const names = new Set<string>(manifest().tools.map((tool) => tool.name))
    for (const name of [...OPENAI_DEFERRED_TOOLS, ...OPENAI_EXCLUDED_TOOLS]) {
      expect(names.has(name), name).toBe(false)
    }
  })

  test("descriptions only reference tools in the profile, and never the brand", () => {
    const names = new Set<string>(manifest().tools.map((tool) => tool.name))
    for (const tool of manifest().tools) {
      const text = JSON.stringify({
        description: tool.description,
        inputSchema: tool.inputSchema,
      })
      for (const match of text.matchAll(DOTTED_OPERATION)) {
        expect(
          names.has(toToolName(match[1] as string)),
          `${tool.name}: ${match[1]}`,
        ).toBe(true)
      }
      expect(text, tool.name).not.toMatch(DYNAMIC_TOOL_NAMES)
      expect(text, tool.name).not.toMatch(BRAND)
    }
  })

  test("contacts_create never accepts gender", () => {
    const tool = manifest().tools.find(
      (item) => item.name === "contacts_create",
    )
    expect(tool?.inputSchema.properties).not.toHaveProperty("gender")
    expect(tool?.inputSchema.required ?? []).not.toContain("gender")
    expect(tool?.adapterBody).toEqual({ gender: "unknown" })
  })

  test("input schemas contain no free-form objects", () => {
    const walk = (node: unknown, where: string): void => {
      if (Array.isArray(node)) {
        for (const item of node) {
          walk(item, where)
        }
        return
      }
      if (node && typeof node === "object") {
        const schema = node as Record<string, unknown>
        if (schema.type === "object" && !schema.properties) {
          expect(schema.additionalProperties, where).toBe(false)
        }
        for (const value of Object.values(schema)) {
          walk(value, where)
        }
      }
    }
    for (const tool of manifest().tools) {
      walk(tool.inputSchema, tool.name)
    }
  })

  test("only outbound and destructive tools keep the _confirm round trip", () => {
    for (const tool of manifest().tools) {
      const confirmed = (
        OPENAI_CONFIRMED_POLICIES as readonly string[]
      ).includes(tool.hitlPolicy)
      expect(tool.hitlPolicy === "none" || confirmed, tool.name).toBe(true)
      expect("_confirm" in tool.inputSchema.properties, tool.name).toBe(
        confirmed,
      )
    }
    const policyOf = (name: string) =>
      manifest().tools.find((tool) => tool.name === name)?.hitlPolicy
    expect(policyOf("contacts_send_message")).toBe("confirm_outbound")
    expect(policyOf("broadcasts_stop")).toBe("confirm_destructive")
  })

  test("every tool matches a live default operation and its hints", () => {
    const byName = new Map(
      operations.map((operation) => [
        toToolName(operation.operationId),
        operation,
      ]),
    )
    for (const tool of manifest().tools) {
      const operation = byName.get(tool.name)
      expect(operation, tool.name).toBeDefined()
      expect(operation?.method, tool.name).toBe(tool.method)
      expect(operation?.path, tool.name).toBe(tool.pathTemplate)
      const meta = operation?.["x-mcp"] as Record<string, unknown>
      expect(meta.visibility, tool.name).toBe("default")
      for (const hint of [
        "readOnlyHint",
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
      ] as const) {
        expect(tool.annotations[hint], `${tool.name}.${hint}`).toBe(meta[hint])
      }
    }
  })

  test("mcp-server and auth agree on the connector profiles", () => {
    expect([...CONNECTOR_PROFILES]).toEqual([...MCP_CONNECTOR_PROFILES])
  })

  test("every tool's path, query and body params match the live spec", () => {
    const byName = new Map(
      operations.map((operation) => [
        toToolName(operation.operationId),
        operation,
      ]),
    )
    const namesIn = (operation: McpSpecOperation, where: string) =>
      (operation.parameters ?? [])
        .filter((parameter) => parameter.in === where)
        .map((parameter) => parameter.name)
    for (const tool of manifest().tools) {
      const operation = byName.get(tool.name) as McpSpecOperation
      const removed = OPENAI_TOOL_OVERRIDES[tool.name]?.removeProperties ?? []
      const liveBody = bodyPropertyNames(
        operation.requestBody?.content?.["application/json"]?.schema,
      ).filter((name) => !removed.includes(name))
      expect(sorted(tool.pathParamNames), `${tool.name} path`).toEqual(
        sorted(namesIn(operation, "path")),
      )
      expect(sorted(tool.queryParamNames), `${tool.name} query`).toEqual(
        sorted(namesIn(operation, "query")),
      )
      expect(sorted(tool.bodyParamNames), `${tool.name} body`).toEqual(
        sorted(liveBody),
      )
    }
  })
})

describe("Claude MCP profile contract", () => {
  const toToolName = (operationId: string) =>
    operationId
      .replace(/([a-z\d])([A-Z])/g, "$1_$2")
      .replace(/\./g, "_")
      .toLowerCase()
  const defaultVisible = () =>
    operations.filter(
      (operation) =>
        (operation["x-mcp"] as Record<string, unknown> | undefined)
          ?.visibility === "default",
    )

  test("every Claude profile tool is a live default-visible operation", () => {
    const visible = new Set(
      defaultVisible().map((operation) => toToolName(operation.operationId)),
    )
    for (const name of CLAUDE_API_TOOLS) {
      expect(visible.has(name), name).toBe(true)
    }
  })

  test("every default-visible operation is in the Claude profile or explicitly excluded", () => {
    // A new default tool must be a deliberate decision for the directory
    // listing: add it to CLAUDE_READ_TOOLS / CLAUDE_WRITE_TOOLS or to
    // CLAUDE_EXCLUDED_TOOLS in apps/mcp-server/src/profiles/claude-contract.ts.
    const decided = new Set<string>([
      ...CLAUDE_API_TOOLS,
      ...CLAUDE_EXCLUDED_TOOLS,
    ])
    const undecided = defaultVisible()
      .map((operation) => toToolName(operation.operationId))
      .filter((name) => !decided.has(name))
    expect(undecided).toEqual([])
  })

  test("every excluded name is a live operation, default-visible or not", () => {
    // The catalog reaches operations without an `mcpSpec` too, so the
    // exclusion list names some that are not default-visible. A rename must
    // fail here instead of silently exposing the renamed operation.
    const live = new Set(
      operations.map((operation) => toToolName(operation.operationId)),
    )
    const stale = CLAUDE_EXCLUDED_TOOLS.filter((name) => !live.has(name))
    expect(stale).toEqual([])
  })
})

describe("x-mcp policy classifications", () => {
  test("every default-visible operation declares all four hints as booleans", () => {
    const hintNames = [
      "readOnlyHint",
      "destructiveHint",
      "idempotentHint",
      "openWorldHint",
    ] as const
    const missing = operations
      .filter(
        (operation) =>
          isWorkspaceTokenOperation(operation) &&
          operation["x-mcp"]?.visibility === "default",
      )
      .flatMap((operation) =>
        hintNames
          .filter(
            (hint) =>
              typeof (operation["x-mcp"] as Record<string, unknown>)?.[hint] !==
              "boolean",
          )
          .map((hint) => `${operation.operationId}.${hint}`),
      )
    expect(missing).toEqual([])
  })

  test("declares complete annotations for validation and broadcast cancellation", () => {
    const annotationByOperation = (operationId: string) =>
      operations.find((operation) => operation.operationId === operationId)?.[
        "x-mcp"
      ]

    expect(annotationByOperation("flows.validate")).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
    expect(annotationByOperation("broadcasts.stop")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    })
  })

  // OpenAI review: destructiveHint is true for anything that overwrites or
  // clears existing data, even when it can be undone. These replace the
  // current assignee, stage or field value; the approval step is unchanged.
  test.each([
    "conversations.assign",
    "pipelines.moveItem",
    "contacts.setCustomField",
  ])("marks %s, which overwrites current state, as destructive", (operationId) => {
    const operation = operations.find(
      (candidate) => candidate.operationId === operationId,
    )
    expect(operation?.["x-mcp"]).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    })
    expect(operation?.["x-mcp"]?.hitlPolicy).toBe("confirm_diff")
  })

  test("marks every DELETE operation as destructive", () => {
    const nonDestructiveDeletes = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => operation.method === "DELETE")
      .filter(
        (operation) => operation["x-mcp"]?.hitlPolicy !== "confirm_destructive",
      )
      .map((operation) => operation.operationId)

    expect(nonDestructiveDeletes).toEqual([])
  })

  test.each([
    ["flows.publish", "confirm_outbound"],
    ["contacts.bulkDelete", "confirm_destructive"],
    ["contacts.bulkAddTags", "confirm_diff"],
    ["contacts.import", "confirm_diff"],
    ["connections.disconnect", "confirm_destructive"],
    ["contacts.clearCustomFields", "confirm_destructive"],
    ["conversations.archive", "confirm_destructive"],
    ["contacts.bulkSubscribeSequences", "confirm_outbound"],
  ] as const)("classifies %s as %s in the generated spec", (operationId, policy) => {
    expect(
      operations.find((operation) => operation.operationId === operationId)?.[
        "x-mcp"
      ]?.hitlPolicy,
    ).toBe(policy)
  })

  test("preserves explicit hints and idempotency parameters across reruns", () => {
    const spec = {
      paths: {
        "/v1/example": {
          post: {
            operationId: "example.remove",
            responses: {},
            "x-mcp": { destructiveHint: false, hitlPolicy: "confirm_diff" },
          },
        },
      },
    }

    withMcpHitlPolicy(spec as never)
    withIdempotencyKeyHeader(spec as never)
    withIdempotencyKeyHeader(spec as never)

    const operation = spec.paths["/v1/example"]
      .post as (typeof spec.paths)["/v1/example"]["post"] & {
      parameters?: unknown[]
    }
    expect(operation["x-mcp"]).toMatchObject({
      destructiveHint: false,
      hitlPolicy: "confirm_diff",
    })
    expect(operation.parameters).toHaveLength(1)
  })

  test("does not advertise aiFiles.search to read-only tokens", () => {
    expect(
      operations.find(
        (operation) => operation.operationId === "aiFiles.search",
      )?.["x-mcp"]?.readOnlyHint,
    ).toBeUndefined()
  })
})

describe("default tool set", () => {
  const defaultOperations = () =>
    operations.filter((op) => op["x-mcp"]?.visibility === "default")

  test(`has at most ${MAX_DEFAULT_VISIBLE_OPERATIONS} operations`, () => {
    expect(defaultOperations().length).toBeLessThanOrEqual(
      MAX_DEFAULT_VISIBLE_OPERATIONS,
    )
  })

  test("the Google Ads operations are hidden, not default", () => {
    const googleAds = operations.filter((op) =>
      op.operationId.startsWith("googleAds."),
    )

    expect(googleAds.map((op) => op.operationId).sort()).toEqual([
      "googleAds.getConnection",
      "googleAds.getOrderSettings",
      "googleAds.getStats",
      "googleAds.listEvents",
      "googleAds.updateOrderSettings",
    ])
    expect(googleAds.map((op) => op["x-mcp"]?.visibility)).not.toContain(
      "default",
    )
  })

  test("contains no DELETE operation", () => {
    const deleteDefaults = defaultOperations()
      .filter((op) => op.method === "DELETE")
      .map((op) => op.operationId)

    expect(deleteDefaults).toEqual([])
  })

  test("every default operation has a useful MCP description", () => {
    const invalidDescriptions = defaultOperations().flatMap((operation) => {
      const description = operation.description
      if (!description || description.length < 80) {
        return operation.operationId
      }

      const referencedOperationIds = [
        ...description.matchAll(/\b[a-z][A-Za-z]+\.[a-z][A-Za-z]+\b/g),
      ].map(([operationId]) => operationId)
      return referencedOperationIds.some(
        (operationId) => operationId !== operation.operationId,
      )
        ? []
        : operation.operationId
    })

    expect(invalidDescriptions).toEqual([])
  })

  test("README lists exactly the default MCP tools", () => {
    const defaultToolNames = new Set(
      defaultOperations().map((operation) =>
        operation.operationId.replace(/[._]/g, "").toLowerCase(),
      ),
    )
    const documentedToolNames = mcpToolNamesFromMarkdownTable(
      sectionBetween(
        readFileSync(MCP_README_PATH, "utf8"),
        MCP_README_TOOLS_HEADING,
        MCP_README_PREREQUISITES_HEADING,
      ),
      1,
    )

    expect({
      documentedButNotDefault: [...documentedToolNames]
        .filter((toolName) => !defaultToolNames.has(toolName))
        .sort(),
      defaultButNotDocumented: [...defaultToolNames]
        .filter((toolName) => !documentedToolNames.has(toolName))
        .sort(),
    }).toEqual({
      documentedButNotDefault: [],
      defaultButNotDocumented: [],
    })
  })

  // A diff here means the default surface changed — intentional per P0.2's
  // curated table, never a byproduct of an unrelated route edit. Update the
  // snapshot only alongside a deliberate addition/removal.
  test("operation ids match the curated snapshot", () => {
    expect(
      defaultOperations()
        .map((op) => op.operationId)
        .sort(),
    ).toMatchSnapshot()
  })
})

describe("workspace settings MCP tool", () => {
  test("workspace_settings_update takes timeDisplayFormat as an optional enum", () => {
    const tool = parseToolsFromSpec(publicSpec as never).find(
      (item) => item.name === "workspace_settings_update",
    )

    expect(tool?.bodyParamNames).toContain("timeDisplayFormat")
    expect(tool?.inputSchema.properties.timeDisplayFormat).toMatchObject({
      enum: ["24-hour", "12-hour"],
    })
    expect(tool?.inputSchema.required ?? []).not.toContain("timeDisplayFormat")
  })
})
