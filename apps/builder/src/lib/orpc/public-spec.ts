import type { OpenAPIGenerator } from "@orpc/openapi"
import { isDeleteOperation } from "@/lib/workspace/delete-operations"
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_RETENTION_HOURS,
  IDEMPOTENT_REPLAYED_HEADER,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from "../idempotency/constants"
import type { McpHitlPolicy, OperationObjectWithMcp } from "./mcp-annotations"

type PublicSpecDocument = Awaited<
  ReturnType<InstanceType<typeof OpenAPIGenerator>["generate"]>
>

export const PUBLIC_SPEC_VERSION = "0.0.1"

export const WORKSPACE_TOKEN_SECURITY_SCHEMES = {
  bearerAuth: { type: "http", scheme: "bearer" },
  developerAccessToken: { type: "http", scheme: "bearer" },
  tokenInSearchParams: { type: "apiKey", in: "query", name: "token" },
} as const

export const CHANNEL_API_TOKEN_SCHEME = "channelApiToken"

export const MOBILE_APP_TOKEN_SCHEME = "mobileAppToken"

export const ACCOUNT_API_TOKEN_SCHEME = "accountApiToken"

export const PUBLIC_SECURITY_SCHEMES = {
  ...WORKSPACE_TOKEN_SECURITY_SCHEMES,
  [CHANNEL_API_TOKEN_SCHEME]: {
    type: "http",
    scheme: "bearer",
    description: "A channel API token, scoped to a single inbox.",
  },
  [MOBILE_APP_TOKEN_SCHEME]: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description:
      "A native mobile app access token (JWT, 10 minutes) from POST /api/auth/mobile/token (grants: password, exchange_code, refresh_token, and id_token for native Sign in with Apple). Acts as the signed-in workspace member; workspace-scoped operations also need the x-workspace-id header.",
  },
  [ACCOUNT_API_TOKEN_SCHEME]: {
    type: "http",
    scheme: "bearer",
    description:
      "An account API token (`cbx_acc_…`) created in Account settings. Acts as its owner across every workspace they own: account-level operations (`/v1/workspaces`) need only the token; workspace-level operations also need the `x-workspace-id` header and the matching grant on the token.",
  },
} as const

const WORKSPACE_TOKEN_SECURITY: Record<string, string[]>[] = [
  { bearerAuth: [] },
  { developerAccessToken: [] },
  { tokenInSearchParams: [] },
]

const CHANNEL_API_TOKEN_SECURITY: Record<string, string[]>[] = [
  { [CHANNEL_API_TOKEN_SCHEME]: [] },
]

const MOBILE_APP_TOKEN_SECURITY: Record<string, string[]>[] = [
  { [MOBILE_APP_TOKEN_SCHEME]: [] },
]

const ACCOUNT_API_TOKEN_SECURITY: Record<string, string[]>[] = [
  { [ACCOUNT_API_TOKEN_SCHEME]: [] },
]

// Account-level operations: only an account API token acts for an account, so
// a workspace API token or MCP token is refused and the document must not
// advertise them as workspace-token operations.
const ACCOUNT_API_TOKEN_PATH_PREFIXES = [
  "/v1/workspaces",
  "/v1/account-ai-credit-usage",
  "/v1/white-label",
]

// Paths under this prefix require a channel API token, never a workspace
// token — the document-level `security` (workspace-token schemes) does not
// apply to them, so every generated spec must override `security` on these
// operations after generation (oRPC 1.14.5 has no per-operation `security`
// hook — only a document-level default via `specGenerateOptions.security`).
const CHANNEL_API_TOKEN_PATH_PREFIX = "/v1/channels/api/"

// Operations that only a native mobile app access token can call: the
// user-level `/v1/me` surface and the member-bound realtime connect token. A
// workspace API token or MCP token has no member identity and is refused, so
// the document must not advertise them as workspace-token operations — the CLI
// and MCP server skip every operation whose security is not a workspace-token
// scheme.
const MOBILE_APP_TOKEN_ONLY_PATHS: ReadonlySet<string> = new Set([
  "/v1/me",
  "/v1/me/workspaces",
  "/v1/me/workspaces/default",
  "/v1/me/device-tokens",
  "/v1/me/password",
  "/v1/me/web-handoff",
  "/v1/realtime/connect-token",
])

const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set([
  "post",
  "put",
  "patch",
  "delete",
])
const READ_ONLY_METHODS: ReadonlySet<string> = new Set(["get", "head"])
const HITL_HTTP_METHODS: ReadonlySet<string> = new Set([
  "get",
  "head",
  "post",
  "put",
  "patch",
  "delete",
])

const OUTBOUND_OPERATION_PATTERNS = [
  /^messages_create$/u,
  /(?:^|_)(?:send|schedule|resend|book|issue|trigger|push|publish|subscribe)(?:_|$)/u,
  /_resume$/u,
  /_thread_control$/u,
  /_enable_bot$/u,
] as const

const DESTRUCTIVE_OPERATION_PATTERN =
  /(?:^|_)(?:delete|remove|reset|stop|cancel|clear|disconnect|archive|block|purge|revoke|unsubscribe)(?:_|$)/u

const normalizeOperationId = (operationId: string): string =>
  operationId
    .replace(/([a-z\d])([A-Z])/gu, "$1_$2")
    .replace(/[.-]/gu, "_")
    .toLowerCase()

export const inferHitlPolicy = (
  method: string,
  operationId: string | undefined,
  readOnlyHint: boolean | undefined,
): McpHitlPolicy => {
  if (READ_ONLY_METHODS.has(method) || readOnlyHint) {
    return "none"
  }

  const normalizedOperationId = operationId
    ? normalizeOperationId(operationId)
    : ""
  if (
    method === "delete" ||
    DESTRUCTIVE_OPERATION_PATTERN.test(normalizedOperationId)
  ) {
    return "confirm_destructive"
  }
  if (
    OUTBOUND_OPERATION_PATTERNS.some((pattern) =>
      pattern.test(normalizedOperationId),
    )
  ) {
    return "confirm_outbound"
  }
  return "confirm_diff"
}

const IDEMPOTENCY_KEY_PARAMETER = {
  name: IDEMPOTENCY_KEY_HEADER,
  in: "header",
  required: false,
  description: `Optional client-generated key (e.g. a UUID, max ${MAX_IDEMPOTENCY_KEY_LENGTH} chars) that makes this write safe to retry. Replaying the same key on the same operation within ${IDEMPOTENCY_RETENTION_HOURS} hours returns the original 2xx response with \`${IDEMPOTENT_REPLAYED_HEADER}: true\`; reusing it with a different payload returns 422, and a key whose first request is still running returns 409. Only successful responses are stored, so a failed attempt releases the key.`,
  schema: { type: "string", maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
} as const

export function publicSpecGenerateOptions(title: string) {
  return {
    info: { title, version: PUBLIC_SPEC_VERSION },
    commonSchemas: {
      UndefinedError: { error: "UndefinedError" as const },
    },
    security: WORKSPACE_TOKEN_SECURITY,
    components: { securitySchemes: PUBLIC_SECURITY_SCHEMES },
  }
}

const forEachOperation = (
  spec: PublicSpecDocument,
  callback: (
    path: string,
    method: string,
    operation: OperationObjectWithMcp,
  ) => void,
): void => {
  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    if (!pathItem) {
      continue
    }
    for (const [method, operation] of Object.entries(pathItem)) {
      if (
        operation &&
        typeof operation === "object" &&
        "responses" in operation
      ) {
        callback(path, method, operation as OperationObjectWithMcp)
      }
    }
  }
}

/**
 * Overrides `security` to the channel-token scheme for every
 * `/v1/channels/api/*` operation in a generated spec (and to the mobile-app
 * scheme for the mobile-only operations), so the document is honest about
 * which token type each operation actually requires (the default `security`
 * supplied by `publicSpecGenerateOptions` only covers workspace-token
 * schemes).
 */
export function withChannelApiTokenSecurity(spec: PublicSpecDocument) {
  forEachOperation(spec, (path, _, operation) => {
    if (path.startsWith(CHANNEL_API_TOKEN_PATH_PREFIX)) {
      operation.security = CHANNEL_API_TOKEN_SECURITY
    }
    if (
      ACCOUNT_API_TOKEN_PATH_PREFIXES.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      operation.security = ACCOUNT_API_TOKEN_SECURITY
    }
    if (MOBILE_APP_TOKEN_ONLY_PATHS.has(path)) {
      operation.security = MOBILE_APP_TOKEN_SECURITY
    }
  })

  return spec
}

/**
 * Stamps every public operation with the MCP human-in-the-loop policy. A route
 * may explicitly override the inferred policy through `mcpSpec`, but a write
 * never silently becomes unguarded when a new public procedure is added.
 */
export function withMcpHitlPolicy(spec: PublicSpecDocument) {
  forEachOperation(spec, (path, method, operation) => {
    if (!HITL_HTTP_METHODS.has(method)) {
      return
    }

    const existing = operation["x-mcp"]
    const hitlPolicy =
      existing?.hitlPolicy ??
      inferHitlPolicy(method, operation.operationId, existing?.readOnlyHint)
    operation["x-mcp"] = {
      ...existing,
      ...(isDeleteOperation(method, path) ? { deleteOperation: true } : {}),
      ...(hitlPolicy === "confirm_destructive" &&
      existing?.destructiveHint === undefined
        ? { destructiveHint: true }
        : {}),
      hitlPolicy,
    }
  })

  return spec
}

/**
 * Adds the optional retry key only to write operations. oRPC 1.14.5 has no
 * method-aware operation hook, so this runs after the document is generated.
 */
export function withIdempotencyKeyHeader(spec: PublicSpecDocument) {
  forEachOperation(spec, (_, method, operation) => {
    if (!IDEMPOTENT_METHODS.has(method)) {
      return
    }

    const parameters = operation.parameters ?? []
    const hasIdempotencyKey = parameters.some(
      (parameter) =>
        parameter !== null &&
        typeof parameter === "object" &&
        "name" in parameter &&
        parameter.name === IDEMPOTENCY_KEY_PARAMETER.name,
    )
    if (!hasIdempotencyKey) {
      operation.parameters = [...parameters, IDEMPOTENCY_KEY_PARAMETER]
    }
  })

  return spec
}
