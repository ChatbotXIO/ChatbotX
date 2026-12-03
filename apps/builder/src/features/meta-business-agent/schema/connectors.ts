import {
  API_KEY_LOCATIONS,
  CONNECTOR_AUTH_TYPES,
  CONNECTOR_PROTOCOLS,
  CONNECTOR_STATUSES,
  MCP_SYNC_STATES,
  USER_AUTH_INJECTION_LOCATIONS,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { z } from "zod"
import { hasChange, RESOURCE_ID_PATTERN } from "./knowledge"

const MAX_NAME_LENGTH = 64
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_URL_LENGTH = 2048
const MAX_SECRET_LENGTH = 8192
const MAX_PEM_LENGTH = 32_768
const MAX_API_KEY_FIELDS = 10
const MAX_SCOPES = 50
const MAX_LOG_LIMIT = 1000
const MAX_LOG_TOP_N = 50

export const connectorIdShape = {
  connectorId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "Connection id. Get it from metaBusinessAgent.listConnectors (connectors[].id).",
    ),
}

const urlField = (what: string) =>
  z
    .string()
    .min(1)
    .max(MAX_URL_LENGTH)
    .describe(
      `${what} Must be an https address without a user name or password, and a public one: addresses that resolve to a private network are refused.`,
    )

const userAuthInjectionSchema = z
  .object({
    location: z
      .enum(USER_AUTH_INJECTION_LOCATIONS)
      .describe("Where the signed-in customer's token goes in each call."),
    fieldName: z.string().min(1).max(MAX_NAME_LENGTH),
    prefix: z.string().max(MAX_NAME_LENGTH).describe("For example `Bearer `."),
  })
  .describe(
    "Where a tool that needs the customer to sign in puts that customer's token.",
  )

// ---------------------------------------------------------- Credential input

const apiKeyFieldSchema = z.object({
  location: z.enum(API_KEY_LOCATIONS).describe("Where the key is sent."),
  name: z
    .string()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .describe("Header or field name."),
  prefix: z
    .string()
    .max(MAX_NAME_LENGTH)
    .nullable()
    .optional()
    .describe("Put before the value, for example `Bearer `."),
  value: z
    .string()
    .min(1)
    .max(MAX_SECRET_LENGTH)
    .describe(
      "The secret. Write-only: it is never returned. A hidden value (`****`) is refused.",
    ),
})

const noAuthSchema = z.object({
  type: z.literal("none").describe("The connection needs no key."),
})

const apiKeyAuthSchema = z.object({
  type: z.literal("apiKey").describe("The agent sends one or more keys."),
  fields: z
    .array(apiKeyFieldSchema)
    .min(1)
    .max(MAX_API_KEY_FIELDS)
    .describe("Every key the agent sends with each call."),
})

const oauthAuthSchema = z.object({
  type: z
    .literal("oauthClientCredentials")
    .describe("The agent signs in with a client id and secret."),
  tokenUrl: urlField("Where the agent fetches its access token."),
  scopes: z.array(z.string().min(1).max(MAX_NAME_LENGTH)).max(MAX_SCOPES),
  clientId: z.string().min(1).max(MAX_SECRET_LENGTH),
  clientSecret: z
    .string()
    .min(1)
    .max(MAX_SECRET_LENGTH)
    .describe("Write-only: it is never returned."),
  tokenRequestContentType: z
    .enum(["form", "json"])
    .optional()
    .describe("How the token request is encoded. Default `form`."),
})

const connectorAuthSchema = z.discriminatedUnion("type", [
  noAuthSchema,
  apiKeyAuthSchema,
  oauthAuthSchema,
])

/** What `setConnectorCredentials` accepts: a credential kind, never "none". */
const connectorCredentialsSchema = z.discriminatedUnion("type", [
  apiKeyAuthSchema,
  oauthAuthSchema,
])

export const setConnectorCredentialsShape = {
  credentials: connectorCredentialsSchema.describe(
    "The whole credential set: it REPLACES what the connection holds, so a key left out is removed. The kind must be the one the connection was created with.",
  ),
}

export const createConnectorShape = {
  name: z
    .string()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .describe(
      "Letters, digits and single underscores, not at the start or end. Fixed after creation. The agent sees it.",
    ),
  description: z
    .string()
    .min(1)
    .max(MAX_DESCRIPTION_LENGTH)
    .describe("What the connection is for. The agent reads it."),
  baseUrl: urlField("The service's address."),
  protocol: z
    .enum(CONNECTOR_PROTOCOLS)
    .describe(
      "`http`: you describe each tool. `mcp`: an MCP server whose tools Meta discovers (read-only here). Fixed after creation.",
    ),
  auth: connectorAuthSchema.describe(
    "How the agent signs in. The secrets are sent to Meta and never returned.",
  ),
  userAuthInjection: userAuthInjectionSchema
    .nullable()
    .optional()
    .describe("Only for tools that need the customer to sign in."),
  requiresCertificate: z
    .boolean()
    .optional()
    .describe(
      "True when the service needs a client certificate: upload it with `setConnectorCertificate`.",
    ),
}

export const updateConnectorShape = {
  description: createConnectorShape.description.optional(),
  baseUrl: createConnectorShape.baseUrl.optional(),
  userAuthInjection: createConnectorShape.userAuthInjection,
  requiresCertificate: createConnectorShape.requiresCertificate,
}

export const hasConnectorChange = hasChange(
  Object.keys(updateConnectorShape) as (keyof typeof updateConnectorShape)[],
)

export const setConnectorCertificateShape = {
  clientCertificate: z
    .string()
    .min(1)
    .max(MAX_PEM_LENGTH)
    .describe("PEM text starting with `-----BEGIN CERTIFICATE-----`."),
  clientKey: z
    .string()
    .min(1)
    .max(MAX_PEM_LENGTH)
    .describe("PEM text of the private key. Write-only: it is never returned."),
  caCertificate: z
    .string()
    .min(1)
    .max(MAX_PEM_LENGTH)
    .optional()
    .describe(
      "PEM text of the certificate authority, when the service needs it.",
    ),
}

// --------------------------------------------------------------- Resources

const mcpSyncResource = z.object({
  sync: z
    .enum(MCP_SYNC_STATES)
    .describe(
      "`pending`: Meta is reading the tools. `ready`: the tools are current. `error`: the last refresh failed and the previous tools are kept.",
    ),
  toolCount: z.number().int().nullable(),
  lastSuccessAt: z.coerce.date().nullable(),
})
export const refreshConnectorToolsResource = mcpSyncResource

export const connectorResource = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  baseUrl: z.string(),
  protocol: z.enum(CONNECTOR_PROTOCOLS),
  auth: z.object({
    type: z
      .enum(CONNECTOR_AUTH_TYPES)
      .describe("`other`: a sign-in kind this platform does not create."),
    apiKeyFields: z
      .array(
        z.object({
          location: z.enum(API_KEY_LOCATIONS),
          name: z.string(),
          prefix: z.string().nullable(),
        }),
      )
      .describe("The keys the agent sends. Their values are never returned."),
    oauthCredentials: z
      .enum(["set", "unknown"])
      .describe(
        "Meta returns nothing for OAuth: `set` only in the answer to the call that sent the credentials.",
      ),
  }),
  userAuthInjection: userAuthInjectionSchema.nullable(),
  certificateRequired: z
    .boolean()
    .nullable()
    .describe("`null` when not known: Meta does not report it."),
  certificate: z
    .object({
      fingerprint: z.string().nullable(),
      expiresAt: z.coerce.date().nullable(),
      subject: z.string().nullable(),
    })
    .nullable(),
  status: z
    .enum(CONNECTOR_STATUSES)
    .describe(
      "`active`: working. `pendingOauth`: waiting for the sign-in to finish. `expired` and `error`: see `statusMessage`.",
    ),
  statusMessage: z.string().nullable(),
  mcpSync: mcpSyncResource.nullable(),
  managedByChatbotx: z
    .boolean()
    .describe(
      "True for the store connection this platform manages: it cannot be changed here.",
    ),
})

export const listConnectorsResponse = z.object({
  connectors: z.array(connectorResource),
})

// --------------------------------------------------------------------- Logs

const booleanQuery = z
  .enum(["true", "false"])
  .transform((value) => value === "true")

export const connectorLogsShape = {
  since: z.coerce
    .date()
    .optional()
    .describe(
      "Start of the range (ISO 8601), at most 7 days ago. Default: Meta's.",
    ),
  until: z.coerce
    .date()
    .optional()
    .describe("End of the range (ISO 8601). The range is at most 7 days."),
  toolId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .optional()
    .describe(
      "Only this tool's calls. Get it from metaBusinessAgent.listTools (tools[].id).",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LOG_LIMIT)
    .optional()
    .describe(`How many entries, 1 to ${MAX_LOG_LIMIT}.`),
  view: z
    .enum(["events", "summary"])
    .default("events")
    .describe(
      "`events` (default): one entry per failed call. `summary`: failures grouped by cause, with a count.",
    ),
  topN: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LOG_TOP_N)
    .optional()
    .describe(`With \`summary\`: how many causes, 1 to ${MAX_LOG_TOP_N}.`),
  includeStats: booleanQuery
    .optional()
    .describe("`true` adds success rate and latency over the window."),
}

export const connectorLogsResource = z.object({
  entries: z.array(
    z.object({
      eventTime: z.string().nullable(),
      failureCode: z.string().nullable(),
      toolName: z.string().nullable(),
      occurrences: z.number().int().nullable(),
      lastSeen: z.string().nullable(),
      errorMessage: z
        .string()
        .nullable()
        .describe("Cut at 64 KB: `truncated` says so."),
      truncated: z.boolean(),
    }),
  ),
  stats: z
    .object({
      startCount: z.number(),
      successCount: z.number(),
      exceptionCount: z.number(),
      successRate: z.number(),
      averageLatencySeconds: z.number(),
      p95LatencySeconds: z.number(),
      p99LatencySeconds: z.number(),
      windowSeconds: z.number().describe("The window these numbers cover."),
    })
    .nullable(),
})
