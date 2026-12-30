import { z } from "zod"
import { DIGITS_REGEX } from "./zod"

export const connectionStatuses = z.enum([
  "connected",
  "degraded",
  "needs_reauth",
  "paused",
  "disconnected",
])
export type ConnectionStatus = z.infer<typeof connectionStatuses>

export const ACTIVE_CONNECTION_STATUSES = [
  "connected",
  "degraded",
] as const satisfies readonly ConnectionStatus[]
export type ActiveConnectionStatus = (typeof ACTIVE_CONNECTION_STATUSES)[number]
export const INACTIVE_CONNECTION_STATUSES = [
  "needs_reauth",
  "paused",
  "disconnected",
] as const satisfies readonly ConnectionStatus[]
/** Fails to type-check when a status is omitted from either partition. */
type AssertEqual<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never
const _assertConnectionStatusPartitionIsExhaustive: AssertEqual<
  ConnectionStatus,
  | (typeof ACTIVE_CONNECTION_STATUSES)[number]
  | (typeof INACTIVE_CONNECTION_STATUSES)[number]
> = true

/** Why a connection last moved into (or stayed in) a non-`connected` status. */
export const connectionStatusReasons = z.enum([
  "manual",
  "workspace_purge",
  "trial_expired",
  "tenant_suspended",
  "token_revoked",
  "provider_revoked",
  // The provider is re-onboarding the account (e.g. WhatsApp Business app
  // moved to another device). Active: quota is held and sends are deferred.
  "provider_offboarded",
  "refresh_failed",
  "verify_failed",
  "quota_exceeded",
  "orphaned_webhook",
])
export type ConnectionStatusReason = z.infer<typeof connectionStatusReasons>

/**
 * Channel-agnostic lifecycle events a provider reports about the account
 * behind a connection. Stored on `Connection.providerEventKind` so an
 * out-of-order or duplicate delivery can be recognised.
 */
export const providerAccountEventKinds = z.enum([
  "revoked",
  "offboarded",
  "reconnected",
])
export type ProviderAccountEventKind = z.infer<typeof providerAccountEventKinds>

/** What a provider reported about why an account event happened; bounded by the channel adapter. */
export type ProviderAccountEventDetail = { reason: string; initiatedBy: string }

/** The part of a `Connection` that says whether, and why, it is not simply connected. */
export type ConnectionStatusState = {
  status: ConnectionStatus
  statusReason: ConnectionStatusReason | null
}

/**
 * Held by the provider while it re-onboards the account: still active (quota
 * held), but sends wait and health checks cannot override the state.
 */
export const isProviderOffboardedConnection = (
  state: ConnectionStatusState | null | undefined,
): boolean =>
  state?.status === "degraded" && state.statusReason === "provider_offboarded"

/**
 * Which connections a provider account event may touch, by the route that
 * delivered it. An account id is not a tenant boundary and a provider sends one
 * event to every app subscribed to the account, so each route only speaks for
 * the rows that connected through ITS app (`appId`).
 */
export type ProviderAccountRouteScope =
  /** The platform app. */
  | { kind: "platform"; appId: string }
  /** A user- or reseller-owned app whose tenant-aware credential owner is `ownerId`. */
  | { kind: "credentialOwner"; ownerId: string; appId: string }
  /** One manually connected integration, which brings its own app. */
  | { kind: "manualIntegration"; integrationId: string; workspaceId: string }

/** One channel number a provider account event may act on. */
export type ProviderAccountTarget = {
  integrationId: string
  workspaceId: string
  /** The workspace owner: the quota owner released on a revoke. */
  workspaceOwnerId: string
  inboxId: string
  /** `null` for a row predating the Connection backfill. */
  connectionId: string | null
}

/** How many targets one batch of a provider account event handles. */
export const PROVIDER_ACCOUNT_TARGET_BATCH_SIZE = 200

/**
 * `Inbox.disconnectReason` predates this `Connection` domain and is narrower
 * than `ConnectionStatusReason`. Lives here (not `@chatbotx.io/database`) for
 * the same reason `connectionStatusReasons` above does — re-exported from
 * `@chatbotx.io/database/partials` for existing backend importers (mirrors
 * the `inboxStatuses` precedent in `@chatbotx.io/utils/conversation`).
 */
export const inboxDisconnectReasons = z.enum([
  "manual",
  "workspace_purge",
  "trial_expired",
  "tenant_suspended",
  "token_revoked",
])
export type InboxDisconnectReason = z.infer<typeof inboxDisconnectReasons>

/**
 * `workspace_purge`, `trial_expired`, and `tenant_suspended` map 1-1 onto
 * their own `Inbox.disconnectReason` values (matching how disconnects were
 * `disconnectReason` directly, before this `Connection` layer existed) —
 * they must NOT collapse into the generic `manual` bucket. Reasons with no
 * Inbox-native equivalent (`verify_failed`, `quota_exceeded`,
 * `orphaned_webhook`) fall back to `manual`.
 */
export const CONNECTION_TO_INBOX_DISCONNECT_REASON: Record<
  ConnectionStatusReason,
  InboxDisconnectReason
> = {
  manual: "manual",
  workspace_purge: "workspace_purge",
  trial_expired: "trial_expired",
  tenant_suspended: "tenant_suspended",
  token_revoked: "token_revoked",
  provider_revoked: "token_revoked",
  provider_offboarded: "manual",
  refresh_failed: "token_revoked",
  verify_failed: "manual",
  quota_exceeded: "manual",
  orphaned_webhook: "manual",
}

/**
 * Each Inbox and each Integration owns at most one Connection. This enum is
 * re-declared here as a Zod enum (same rationale as `channelTypes`) so the
 * database layer and public API schemas can validate against it without
 * depending on the SDK package.
 */
export const connectionKinds = z.enum(["channel", "integration"])
export type ConnectionKind = z.infer<typeof connectionKinds>

const connectionConfigFieldTypes = z.enum([
  "string",
  "secret",
  "number",
  "boolean",
  "enum",
  "url",
])

const connectionConfigItemSchema = z.object({
  type: z.enum([...connectionConfigFieldTypes.options, "object"]),
  enumValues: z.array(z.string()).optional(),
  fields: z
    .array(
      z.object({
        name: z.string(),
        type: connectionConfigFieldTypes,
        required: z.boolean(),
        enumValues: z.array(z.string()).optional(),
        format: z.string().optional(),
        pattern: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional(),
  format: z.string().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
})

export const connectionConfigFieldSchema = z.object({
  name: z.string(),
  type: z.enum([...connectionConfigFieldTypes.options, "array"]),
  required: z.boolean(),
  labelKey: z.string().optional(),
  enumValues: z.array(z.string()).optional(),
  items: connectionConfigItemSchema.optional(),
  format: z.string().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
})
export type ConnectionConfigField = z.infer<typeof connectionConfigFieldSchema>

/** One-time credential a self-serve connect returns exactly once (`connections.create`). */
export const selfServeSecretSchema = z.object({
  kind: z.literal("api_channel_token"),
  token: z.string(),
})
export type SelfServeSecret = z.infer<typeof selfServeSecretSchema>

type JsonSchema = {
  type?: string
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  const?: unknown
  default?: unknown
  description?: string
  enum?: unknown[]
  format?: string
  pattern?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
}

type ConnectionConfigItem = NonNullable<ConnectionConfigField["items"]>

const mergeSchemas = (schemas: JsonSchema[]): JsonSchema => {
  if (schemas.length === 1) {
    return schemas[0] ?? {}
  }

  const propertyNames = new Set(
    schemas.flatMap((schema) => Object.keys(schema.properties ?? {})),
  )
  const required = new Set(propertyNames)
  for (const schema of schemas) {
    for (const name of required) {
      if (!schema.required?.includes(name)) {
        required.delete(name)
      }
    }
  }
  const values = schemas.flatMap(
    (schema) =>
      schema.enum ?? (schema.const === undefined ? [] : [schema.const]),
  )
  const types = [
    ...new Set(schemas.map((schema) => schema.type).filter(Boolean)),
  ]
  const description = schemas.find((schema) => schema.description)?.description

  return {
    ...(types.length === 1 ? { type: types[0] } : {}),
    ...(values.length > 0 ? { enum: values } : {}),
    ...(schemas.some((schema) => schema.properties)
      ? {
          properties: Object.fromEntries(
            [...propertyNames].map((name) => [
              name,
              mergeSchemas(
                schemas.flatMap((schema) =>
                  schema.properties?.[name] ? [schema.properties[name]] : [],
                ),
              ),
            ]),
          ),
        }
      : {}),
    ...(required.size > 0 ? { required: [...required] } : {}),
    ...(description ? { description } : {}),
  }
}

const resolveNonNullSchema = (schema: JsonSchema): JsonSchema => {
  const variants = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].filter(
    (item) => item.type !== "null",
  )
  if (variants.length === 0) {
    return schema
  }
  return { ...schema, ...mergeSchemas(variants.map(resolveNonNullSchema)) }
}

const configTypeForSchema = (
  schema: JsonSchema,
): ConnectionConfigField["type"] | "object" => {
  if (schema.enum) {
    return "enum"
  }
  switch (schema.type) {
    case "array":
    case "boolean":
    case "number":
    case "string":
      return schema.format === "uri" ? "url" : schema.type
    case "integer":
      return "number"
    case "object":
      return "object"
    default:
      throw new Error(
        `Unsupported JSON Schema config type: ${schema.type ?? "unknown"}`,
      )
  }
}

const formatForSchema = (schema: JsonSchema): string | undefined =>
  schema.pattern === DIGITS_REGEX.source ? "bigint-string" : schema.format

/** A field with a zod `.default()` is optional to the caller even when listed as required. */
const isRequired = (schema: JsonSchema, required: boolean): boolean =>
  required && !("default" in schema)

const configItemForSchema = (rawSchema: JsonSchema): ConnectionConfigItem => {
  const schema = resolveNonNullSchema(rawSchema)
  const type = configTypeForSchema(schema)
  if (type === "array") {
    throw new Error("Nested array config fields are not supported")
  }
  if (type === "object") {
    const required = new Set(schema.required)
    return {
      type,
      ...(schema.description ? { description: schema.description } : {}),
      ...(schema.properties
        ? {
            fields: Object.entries(schema.properties).map(([name, property]) =>
              configItemFieldForSchema(name, property, required.has(name)),
            ),
          }
        : {}),
    }
  }

  const format = formatForSchema(schema)
  return {
    type,
    ...(schema.enum
      ? {
          enumValues: schema.enum.filter(
            (value): value is string => typeof value === "string",
          ),
        }
      : {}),
    ...(format ? { format } : {}),
    ...(schema.pattern ? { pattern: schema.pattern } : {}),
    ...(schema.description ? { description: schema.description } : {}),
  }
}

const configItemFieldForSchema = (
  name: string,
  rawSchema: JsonSchema,
  required: boolean,
): NonNullable<ConnectionConfigItem["fields"]>[number] => {
  const schema = resolveNonNullSchema(rawSchema)
  const item = configItemForSchema(schema)
  if (item.type === "object") {
    throw new Error("Nested object config fields are not supported")
  }
  return {
    name,
    ...item,
    required: isRequired(schema, required),
  } as NonNullable<ConnectionConfigItem["fields"]>[number]
}

const configFieldForSchema = (
  name: string,
  rawSchema: JsonSchema,
  required: boolean,
): ConnectionConfigField => {
  const schema = resolveNonNullSchema(rawSchema)
  const type = configTypeForSchema(schema)
  if (type === "array") {
    return {
      name,
      type,
      required: isRequired(schema, required),
      ...(schema.items ? { items: configItemForSchema(schema.items) } : {}),
      ...(schema.description ? { description: schema.description } : {}),
    }
  }

  const item = configItemForSchema(schema)
  if (item.type === "object") {
    throw new Error("Top-level object config fields are not supported")
  }
  return {
    name,
    ...item,
    required: isRequired(schema, required),
  } as ConnectionConfigField
}

/** Converts a Zod object schema to the connection catalog's field metadata. */
export const zodToConfigFields = (
  schema: z.ZodObject,
): ConnectionConfigField[] => {
  const jsonSchema = z.toJSONSchema(schema) as JsonSchema
  const required = new Set(jsonSchema.required)
  return Object.entries(jsonSchema.properties ?? {}).map(([name, property]) =>
    configFieldForSchema(name, property, required.has(name)),
  )
}

export const connectSessionNextActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open_url"), url: z.string() }),
  z.object({
    type: z.literal("enter_input"),
    inputFields: z.array(connectionConfigFieldSchema),
  }),
  z.object({ type: z.literal("wait") }),
])
export type ConnectSessionNextAction = z.infer<
  typeof connectSessionNextActionSchema
>

/** `ConnectSession.purpose` — set server-side, never accepted from client input. */
export const connectSessionPurposes = z.enum([
  "connect",
  "reconnect",
  "capi",
  "whatsapp_reconnect",
  "facebook_ads",
  "tiktok_ads",
  "messaging_ads",
  "lead_ads",
  "meta_catalog",
])
export type ConnectSessionPurpose = z.infer<typeof connectSessionPurposes>

/** `ConnectSession.status` lifecycle. `expireDue` transitions due rows to `expired`. */
export const connectSessionStatuses = z.enum([
  "pending",
  "authorized",
  "awaiting_selection",
  "completed",
  "failed",
  "expired",
  "cancelled",
])
export type ConnectSessionStatus = z.infer<typeof connectSessionStatuses>

export const ACTIVE_CONNECT_SESSION_STATUSES = [
  "pending",
  "authorized",
  "awaiting_selection",
] as const satisfies readonly ConnectSessionStatus[]
export const TERMINAL_CONNECT_SESSION_STATUSES = [
  "completed",
  "failed",
  "expired",
  "cancelled",
] as const satisfies readonly ConnectSessionStatus[]
/** Fails to type-check when a status is omitted from either partition. */
const _assertConnectSessionStatusPartitionIsExhaustive: AssertEqual<
  ConnectSessionStatus,
  | (typeof ACTIVE_CONNECT_SESSION_STATUSES)[number]
  | (typeof TERMINAL_CONNECT_SESSION_STATUSES)[number]
> = true

export const connectSessionErrorCodes = z.enum([
  "state_mismatch",
  "expired",
  "provider_denied",
  "exchange_failed",
  "provider_error",
  "no_candidates",
  "already_connected",
  "quota_exceeded",
  "trial_expired",
  "internal_error",
])
export type ConnectSessionErrorCode = z.infer<typeof connectSessionErrorCodes>

/**
 * Provider-specific reasons a connect failed, finer than the stored
 * `ConnectSessionErrorCode` (a DB CHECK-constrained column, so it cannot grow
 * without a migration). They travel only in the `connect_error` redirect
 * parameter, never in the database.
 */
export const connectFailureCauses = z.enum([
  "developer_token_missing",
  "developer_token_not_approved",
  "project_not_approved",
  "permission_denied",
  "api_not_enabled",
  "credentials_invalid",
  "scope_missing",
  "legacy_upload_not_allowed",
  "multiple_accounts",
  "no_account",
  "account_in_use",
  "account_mismatch",
])
export type ConnectFailureCause = z.infer<typeof connectFailureCauses>

/** Query parameter the OAuth callback appends to the return URL on a failed or stalled connect. */
export const CONNECT_ERROR_QUERY_PARAM = "connect_error"

/** Every value the `connect_error` query parameter may carry; anything else must be ignored. */
export const connectErrorQueryCodes = z.enum([
  ...connectSessionErrorCodes.options,
  "provider_unavailable",
  ...connectFailureCauses.options,
])
export type ConnectErrorQueryCode = z.infer<typeof connectErrorQueryCodes>

/**
 * The `connect_error` value on the neutral `/connect/{sessionId}` page when a
 * browser-bound session's callback came from another browser. Not a
 * `ConnectErrorQueryCode`: it is never appended to a return URL, so no
 * return page has to word it.
 */
export const BROWSER_MISMATCH_CONNECT_ERROR = "browser_mismatch"

/** The neutral completion page for a callback that came from another browser than the one that started the session. */
export const browserMismatchPath = (sessionId: string): string =>
  `/connect/${sessionId}?${CONNECT_ERROR_QUERY_PARAM}=${BROWSER_MISMATCH_CONNECT_ERROR}`

const URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i

/**
 * `returnUrl` with `?connect_error=<code>` set, preserving its other query
 * params (e.g. `?session=`) and hash. A relative URL stays relative.
 */
export const appendConnectError = (
  returnUrl: string,
  code: ConnectErrorQueryCode,
): string => {
  const isAbsolute = URL_SCHEME_PATTERN.test(returnUrl)
  const url = new URL(returnUrl, "http://relative.invalid")
  url.searchParams.set(CONNECT_ERROR_QUERY_PARAM, code)
  if (isAbsolute) {
    return url.toString()
  }
  const relative = `${url.pathname}${url.search}${url.hash}`
  // URL normalisation can turn `/..//evil.com` into `//evil.com`, which a
  // browser reads as a protocol-relative URL to another host. Never emit one:
  // fall back to the site root, keeping only the error code.
  return isSafeRelativeRedirect(relative)
    ? relative
    : `/?${CONNECT_ERROR_QUERY_PARAM}=${code}`
}

/** A single leading `/` (not `//` or `/\`), no backslash, no control characters. */
const isSafeRelativeRedirect = (value: string): boolean => {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  ) {
    return false
  }
  return !Array.from(value).some((character) => {
    const point = character.charCodeAt(0)
    return point <= 31 || point === 127
  })
}

const failureCauseCandidate = (error: object): unknown => {
  if ("failureCause" in error) {
    return error.failureCause
  }
  if ("data" in error && typeof error.data === "object" && error.data) {
    return (error.data as { cause?: unknown }).cause
  }
  return
}

/**
 * The provider-specific failure cause carried by a thrown connect error, if
 * any: `ConnectionProviderRejectedError.failureCause` or the `cause` entry of
 * a `ChatbotXException.data`. Duck-typed so this package needs neither class.
 */
export const connectFailureCauseOf = (
  error: unknown,
): ConnectFailureCause | undefined => {
  if (typeof error !== "object" || error === null) {
    return
  }
  const candidate = failureCauseCandidate(error)
  const parsed = connectFailureCauses.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}
