import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import type {
  ApiKeyConfig,
  Connector as MetaConnector,
  CreateConnectorInput as MetaCreateConnectorInput,
  UpdateConnectorInput as MetaUpdateConnectorInput,
  UserAuthInjectionConfig,
} from "@chatbotx.io/integration-meta-business-agent"
import { notFoundException, validationException } from "../errors"
import { externalAgentConnectorService } from "../external-agent-connector/service"
import type {
  API_KEY_LOCATIONS,
  CONNECTOR_AUTH_TYPES,
  CONNECTOR_PROTOCOLS,
  CONNECTOR_STATUSES,
  MCP_SYNC_STATES,
  USER_AUTH_INJECTION_LOCATIONS,
} from "./constants"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  metaBusinessAgentConnectorManagedException,
  metaBusinessAgentNameTakenException,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentUnexpectedResponseException,
} from "./errors"
import {
  deleteIfPresent,
  findExistingCreate,
  reconcileUnknownOutcome,
  writeOnce,
} from "./knowledge-write"
import {
  callMeta,
  callMetaRedacted,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runLocked,
} from "./runtime"
import { SECONDS_TO_MS } from "./schema"
import { STORE_CONNECTOR_NAME } from "./store-tools"
import type { MetaBusinessAgentTarget } from "./target"
import { assertAllowedUrl } from "./url-policy"

// ---------------------------------------------------------------- Connections

export type ConnectorProtocol = (typeof CONNECTOR_PROTOCOLS)[number]

export type ApiKeyLocation = (typeof API_KEY_LOCATIONS)[number]

export type UserAuthInjection = {
  location: (typeof USER_AUTH_INJECTION_LOCATIONS)[number]
  fieldName: string
  prefix: string
}

/** One key the agent sends with every call. The value is write-only. */
export type ApiKeyField = {
  location: ApiKeyLocation
  name: string
  prefix?: string | null
  value: string
}

export type NoAuthInput = { type: "none" }
export type ApiKeyAuthInput = { type: "apiKey"; fields: ApiKeyField[] }
export type OauthAuthInput = {
  type: "oauthClientCredentials"
  tokenUrl: string
  scopes: string[]
  clientId: string
  clientSecret: string
  tokenRequestContentType?: "form" | "json"
}
export type ConnectorAuthInput = NoAuthInput | ApiKeyAuthInput | OauthAuthInput
/** What `setConnectorCredentials` accepts: the credential kinds, never "none". */
export type ConnectorCredentialsInput = ApiKeyAuthInput | OauthAuthInput

export type CreateConnectorInput = {
  name: string
  description: string
  baseUrl: string
  protocol: ConnectorProtocol
  auth: ConnectorAuthInput
  userAuthInjection?: UserAuthInjection | null
  requiresCertificate?: boolean
}

/** The name and protocol are fixed after create; credentials have their own action. */
export type UpdateConnectorInput = {
  description?: string
  baseUrl?: string
  userAuthInjection?: UserAuthInjection | null
  requiresCertificate?: boolean
}

export type CertificateInput = {
  clientCertificate: string
  clientKey: string
  caCertificate?: string
}

export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number]

const STATUS_BY_META: Record<
  MetaConnector["connection_status"]["status"],
  ConnectorStatus
> = {
  ACTIVE: "active",
  PENDING_OAUTH: "pendingOauth",
  EXPIRED: "expired",
  ERROR: "error",
}

export type McpSyncState = (typeof MCP_SYNC_STATES)[number]

type McpToolSync = NonNullable<MetaConnector["mcp_tool_sync"]>
const SYNC_BY_META: Record<McpToolSync["status"], McpSyncState> = {
  READY: "ready",
  PENDING: "pending",
  ERROR: "error",
}

export type ConnectorMcpSync = {
  sync: McpSyncState
  toolCount: number | null
  lastSuccessAt: Date | null
}

type ConnectorAuthType = (typeof CONNECTOR_AUTH_TYPES)[number]
export const AUTH_TYPE_BY_META: Record<
  MetaConnector["auth_type"],
  ConnectorAuthType
> = {
  NONE: "none",
  API_KEY: "apiKey",
  OAUTH2_CLIENT_CREDENTIALS: "oauthClientCredentials",
  OAUTH2: "other",
  BASIC: "other",
  CUSTOM: "other",
}

/** The auth types Meta accepts on a write; the others only appear in responses. */
const META_AUTH_TYPE_BY_INPUT: Record<
  ConnectorAuthInput["type"],
  MetaCreateConnectorInput["auth_type"]
> = {
  none: "NONE",
  apiKey: "API_KEY",
  oauthClientCredentials: "OAUTH2_CLIENT_CREDENTIALS",
}

const META_PROTOCOL: Record<
  ConnectorProtocol,
  NonNullable<MetaCreateConnectorInput["connector_protocol"]>
> = { http: "HTTP", mcp: "MCP" }

type ApiKeyGroup = "headers" | "query_params" | "body_params"
const API_KEY_GROUP_BY_LOCATION: Record<ApiKeyLocation, ApiKeyGroup> = {
  header: "headers",
  query: "query_params",
  body: "body_params",
}
const LOCATION_BY_API_KEY_GROUP: Record<ApiKeyGroup, ApiKeyLocation> = {
  headers: "header",
  query_params: "query",
  body_params: "body",
}

const API_KEY_GROUPS = Object.keys(LOCATION_BY_API_KEY_GROUP) as ApiKeyGroup[]

export type ConnectorDetail = {
  id: string
  name: string
  description: string
  baseUrl: string
  protocol: ConnectorProtocol
  auth: {
    type: ConnectorAuthType
    /** Values are never returned (Meta masks them): the field and its prefix only. */
    apiKeyFields: {
      location: ApiKeyLocation
      name: string
      prefix: string | null
    }[]
    /** Meta returns nothing for OAuth: "set" only in the answer to the call that sent it. */
    oauthCredentials: "set" | "unknown"
  }
  userAuthInjection: UserAuthInjection | null
  /** Meta's response has no `requires_certificate`: only a stored certificate proves it. */
  certificateRequired: boolean | null
  certificate: {
    fingerprint: string | null
    expiresAt: Date | null
    subject: string | null
  } | null
  status: ConnectorStatus
  statusMessage: string | null
  mcpSync: ConnectorMcpSync | null
  managedByChatbotx: boolean
}

/** A masked value Meta returned; sending it back would overwrite a real key with asterisks. */
const MASKED_VALUE = /^\*+$/
/** Letters, digits and single underscores, none leading or trailing. */
const CONNECTOR_NAME = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*$/
const STATUS_MESSAGE_MAX_LENGTH = 300

export const isManaged = (
  store: ExternalAgentConnectorModel | null,
  connector: { id: string; name: string },
): boolean =>
  store !== null &&
  (store.externalConnectorId === connector.id ||
    (store.status === "pending" && connector.name === STORE_CONNECTOR_NAME))

export const toDetail = (
  meta: MetaConnector,
  store: ExternalAgentConnectorModel | null,
  options: { oauthSentByUs?: boolean } = {},
): ConnectorDetail => {
  const apiKey = meta.auth_config?.api_key
  const certificate = meta.mtls_config?.has_certificate
    ? meta.mtls_config
    : null
  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    baseUrl: meta.base_url,
    protocol: meta.connector_protocol === "MCP" ? "mcp" : "http",
    auth: {
      type: AUTH_TYPE_BY_META[meta.auth_type],
      apiKeyFields: API_KEY_GROUPS.flatMap((group) =>
        (apiKey?.[group] ?? []).map((field) => ({
          location: LOCATION_BY_API_KEY_GROUP[group],
          name: field.field_name,
          prefix: field.prefix ?? null,
        })),
      ),
      oauthCredentials: options.oauthSentByUs ? "set" : "unknown",
    },
    userAuthInjection: meta.user_auth_injection_config
      ? {
          location: meta.user_auth_injection_config.location,
          fieldName: meta.user_auth_injection_config.field_name,
          prefix: meta.user_auth_injection_config.prefix,
        }
      : null,
    certificateRequired: certificate ? true : null,
    certificate: certificate
      ? {
          fingerprint: certificate.fingerprint ?? null,
          expiresAt: certificate.expires_at
            ? new Date(certificate.expires_at * SECONDS_TO_MS)
            : null,
          subject: certificate.subject ?? null,
        }
      : null,
    status: STATUS_BY_META[meta.connection_status.status],
    statusMessage: meta.connection_status.error_message
      ? meta.connection_status.error_message.slice(0, STATUS_MESSAGE_MAX_LENGTH)
      : null,
    mcpSync: toMcpSync(meta.mcp_tool_sync),
    managedByChatbotx: isManaged(store, meta),
  }
}

const toMcpSync = (
  sync: MetaConnector["mcp_tool_sync"],
): ConnectorMcpSync | null =>
  sync
    ? {
        sync: SYNC_BY_META[sync.status],
        toolCount: sync.tool_count ?? null,
        lastSuccessAt: sync.last_successful_at
          ? new Date(sync.last_successful_at * SECONDS_TO_MS)
          : null,
      }
    : null

const toMetaInjection = (
  injection: UserAuthInjection,
): UserAuthInjectionConfig => ({
  location: injection.location,
  field_name: injection.fieldName,
  prefix: injection.prefix,
})

// ------------------------------------------------------------ Input checking

const assertSecretValue = (field: string, value: string): void => {
  if (!value.trim() || MASKED_VALUE.test(value.trim())) {
    throw validationException(
      field,
      "Enter the real value: a hidden value (****) is never sent back",
    )
  }
}

const assertApiKeyFields = (fields: ApiKeyField[]): void => {
  if (fields.length === 0) {
    throw validationException("fields", "Add at least one key")
  }
  const seen = new Set<string>()
  for (const field of fields) {
    const identity = `${field.location}:${field.name.trim().toLowerCase()}`
    if (!field.name.trim() || seen.has(identity)) {
      throw validationException("fields", "Each key needs its own name")
    }
    seen.add(identity)
    assertSecretValue("fields", field.value)
  }
}

const assertOauth = async (auth: OauthAuthInput): Promise<void> => {
  await assertAllowedUrl("tokenUrl", auth.tokenUrl)
  if (!auth.clientId.trim()) {
    throw validationException("clientId", "Enter the client id")
  }
  assertSecretValue("clientSecret", auth.clientSecret)
}

export const assertCredentials = async (
  credentials: ConnectorAuthInput,
): Promise<void> => {
  if (credentials.type === "apiKey") {
    assertApiKeyFields(credentials.fields)
  } else if (credentials.type === "oauthClientCredentials") {
    await assertOauth(credentials)
  }
}

const toApiKeyConfig = (fields: ApiKeyField[]): ApiKeyConfig => {
  const config: ApiKeyConfig = {}
  for (const field of fields) {
    const group = API_KEY_GROUP_BY_LOCATION[field.location]
    config[group] = [
      ...(config[group] ?? []),
      {
        field_name: field.name.trim(),
        value: field.value,
        ...(field.prefix ? { prefix: field.prefix } : {}),
      },
    ]
  }
  return config
}

const toMetaOauth = (auth: OauthAuthInput) => ({
  token_url: auth.tokenUrl,
  scopes_to_request: auth.scopes,
  client_id: auth.clientId.trim(),
  client_secret: auth.clientSecret,
  ...(auth.tokenRequestContentType
    ? {
        token_request_content_type:
          auth.tokenRequestContentType === "json"
            ? ("application/json" as const)
            : ("application/x-www-form-urlencoded" as const),
      }
    : {}),
})

const toMetaCreateInput = (
  input: CreateConnectorInput,
): MetaCreateConnectorInput => {
  const authConfig = {
    none: undefined,
    apiKey:
      input.auth.type === "apiKey"
        ? { api_key: toApiKeyConfig(input.auth.fields) }
        : undefined,
    oauthClientCredentials:
      input.auth.type === "oauthClientCredentials"
        ? { oauth2_client_credentials: toMetaOauth(input.auth) }
        : undefined,
  }[input.auth.type]
  return {
    name: input.name,
    description: input.description,
    base_url: input.baseUrl,
    auth_type: META_AUTH_TYPE_BY_INPUT[input.auth.type],
    connector_protocol: META_PROTOCOL[input.protocol],
    ...(authConfig ? { auth_config: authConfig } : {}),
    ...(input.userAuthInjection
      ? { user_auth_injection_config: toMetaInjection(input.userAuthInjection) }
      : {}),
    ...(input.requiresCertificate === undefined
      ? {}
      : { requires_certificate: input.requiresCertificate }),
  }
}

/** The PUT body: the current connector with the patch applied. Credentials are never part of it. */
const toMetaUpdateInput = (
  current: MetaConnector,
  patch: UpdateConnectorInput,
): MetaUpdateConnectorInput => {
  const authType = AUTH_TYPE_BY_META[current.auth_type]
  if (authType === "other") {
    throw validationException(
      "auth",
      "This connection's sign-in type cannot be edited here",
    )
  }
  const injection =
    patch.userAuthInjection === undefined
      ? current.user_auth_injection_config
      : patch.userAuthInjection && toMetaInjection(patch.userAuthInjection)
  const requiresCertificate =
    patch.requiresCertificate ??
    (current.mtls_config?.has_certificate ? true : undefined)
  return {
    name: current.name,
    description: patch.description ?? current.description,
    base_url: patch.baseUrl ?? current.base_url,
    auth_type: META_AUTH_TYPE_BY_INPUT[authType],
    ...(current.connector_protocol
      ? { connector_protocol: current.connector_protocol }
      : {}),
    ...(injection ? { user_auth_injection_config: injection } : {}),
    ...(requiresCertificate === undefined
      ? {}
      : { requires_certificate: requiresCertificate }),
  }
}

/** Whether a connector already carries what an update sent: the fields a read-back can show. */
const hasSentUpdate = (
  connector: MetaConnector,
  sent: MetaUpdateConnectorInput,
): boolean => {
  const wanted = sent.user_auth_injection_config
  return (
    connector.description === sent.description &&
    connector.base_url === sent.base_url &&
    hasSameInjection(
      connector,
      wanted && {
        location: wanted.location,
        fieldName: wanted.field_name,
        prefix: wanted.prefix,
      },
    )
  )
}

/** The sign-in injection a connection carries, as the create input would send it. */
const hasSameInjection = (
  meta: MetaConnector,
  injection: UserAuthInjection | null | undefined,
): boolean => {
  const actual = meta.user_auth_injection_config
  return injection
    ? actual?.location === injection.location &&
        actual.field_name === injection.fieldName &&
        actual.prefix === injection.prefix
    : !actual
}

/**
 * Meta's response has no `requires_certificate`; only a stored certificate
 * proves it. A connection that already holds one is another connection than a
 * request that does not ask for one (the opposite cannot be told: a request
 * for a certificate that is not uploaded yet matches a fresh connection).
 */
const hasSameCertificateNeed = (
  meta: MetaConnector,
  requiresCertificate: boolean | undefined,
): boolean => requiresCertificate === true || !meta.mtls_config?.has_certificate

const isSameConnector = (
  meta: MetaConnector,
  input: CreateConnectorInput,
): boolean =>
  meta.name === input.name &&
  meta.description === input.description &&
  meta.base_url === input.baseUrl &&
  (meta.connector_protocol ?? "HTTP") === META_PROTOCOL[input.protocol] &&
  meta.auth_type === META_AUTH_TYPE_BY_INPUT[input.auth.type] &&
  hasSameInjection(meta, input.userAuthInjection) &&
  hasSameCertificateNeed(meta, input.requiresCertificate)

// ---------------------------------------------------------------- Operations

export const loadStoreRow = (request: MetaBusinessAgentRequest) =>
  externalAgentConnectorService.getByInbox({
    workspaceId: request.workspaceId,
    inboxId: request.inboxId,
    provider: "metaBusinessAgent",
  })

/**
 * One connection or tool change under the connectors lock: the store provisioning
 * shares it, so the managed check cannot be overtaken by a concurrent connect.
 * The setup summary is dropped whatever the outcome.
 */
export const withConnectorsLock = async <TResult>(
  request: MetaBusinessAgentRequest,
  run: (target: MetaBusinessAgentTarget) => Promise<TResult>,
): Promise<TResult> => {
  const target = await requireTarget(request)
  try {
    return await runLocked(
      META_BUSINESS_AGENT_LOCKS.connectors(request.inboxId),
      () => run(target),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

/** The connector, `null` when Meta has none with this id. */
export const findConnector = (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
): Promise<MetaConnector | null> =>
  callMeta("read", async () => {
    try {
      return await request.gateway.getConnector(target, connectorId)
    } catch (error) {
      if (isMetaBusinessAgentFailureCode(error, "notFound")) {
        return null
      }
      throw error
    }
  })

/**
 * The connector, refused when it is the store's: every mutation goes through
 * here, inside the lock. `null` when it does not exist.
 */
const loadMutableConnectorOrNull = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
): Promise<MetaConnector | null> => {
  const [connector, store] = await Promise.all([
    findConnector(request, target, connectorId),
    loadStoreRow(request),
  ])
  if (connector && isManaged(store, connector)) {
    throw metaBusinessAgentConnectorManagedException()
  }
  return connector
}

export const loadMutableConnector = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
): Promise<MetaConnector> => {
  const connector = await loadMutableConnectorOrNull(
    request,
    target,
    connectorId,
  )
  if (!connector) {
    throw notFoundException("Not found at Meta")
  }
  return connector
}

const listConnectors = async (
  request: MetaBusinessAgentRequest,
): Promise<ConnectorDetail[]> => {
  const target = await requireTarget(request)
  const [connectors, store] = await Promise.all([
    callMeta("read", () => request.gateway.listConnectors(target)),
    loadStoreRow(request),
  ])
  return connectors.map((connector) => toDetail(connector, store))
}

const getConnector = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
): Promise<ConnectorDetail> => {
  const target = await requireTarget(request)
  const [connector, store] = await Promise.all([
    callMeta("read", () => request.gateway.getConnector(target, connectorId)),
    loadStoreRow(request),
  ])
  return toDetail(connector, store)
}

const assertCreateInput = async (
  input: CreateConnectorInput,
): Promise<void> => {
  if (!CONNECTOR_NAME.test(input.name)) {
    throw validationException(
      "name",
      "Use letters, numbers and single underscores, not at the start or end",
    )
  }
  await assertAllowedUrl("baseUrl", input.baseUrl)
  await assertCredentials(input.auth)
}

/** Applies a credential set (a whole-set replace, so repeating it is safe). */
export const upsertCredentials = (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
  credentials: ConnectorCredentialsInput,
): Promise<MetaConnector> =>
  credentials.type === "apiKey"
    ? request.gateway.upsertConnectorApiKey(
        target,
        connectorId,
        toApiKeyConfig(credentials.fields),
      )
    : request.gateway.upsertConnectorOAuth(
        target,
        connectorId,
        toMetaOauth(credentials),
      )

/**
 * Retry-safe: a connection with the same name and fields is the result, and the
 * submitted credentials are applied to it again (a whole-set replace, so
 * repeating it is safe; a credential cannot be compared with what Meta holds).
 * The same name with other fields is `nameTaken`, and the store's own connection
 * is never touched. Nothing a secret touched is logged: see `callMetaRedacted`.
 */
const createConnector = async (
  request: MetaBusinessAgentRequest,
  input: CreateConnectorInput,
): Promise<ConnectorDetail> => {
  await assertCreateInput(input)
  return await withConnectorsLock(request, async (target) => {
    const store = await loadStoreRow(request)
    if (store?.status === "pending" && input.name === STORE_CONNECTOR_NAME) {
      throw metaBusinessAgentConnectorManagedException()
    }
    const sent = toMetaCreateInput(input)
    const isSubmitted = (connector: MetaConnector) =>
      isSameConnector(connector, input)
    const list = () => request.gateway.listConnectors(target)
    const created = await callMetaRedacted("write", async () => {
      const sameName = (await list()).filter(
        (connector) => connector.name === input.name,
      )
      if (sameName.length > 0) {
        const existing = findExistingCreate(sameName, isSubmitted)
        if (!existing) {
          throw metaBusinessAgentNameTakenException()
        }
        // Never overwrite the credentials ChatbotX issued for the store.
        if (isManaged(store, existing)) {
          throw metaBusinessAgentConnectorManagedException()
        }
        return input.auth.type === "none"
          ? existing
          : await upsertCredentials(request, target, existing.id, input.auth)
      }
      try {
        return await writeOnce(
          () => request.gateway.createConnector(target, sent),
          list,
          isSubmitted,
        )
      } catch (error) {
        if (isMetaBusinessAgentFailureCode(error, "alreadyExists")) {
          throw metaBusinessAgentNameTakenException()
        }
        throw error
      }
    })
    return toDetail(created, store, {
      oauthSentByUs: input.auth.type === "oauthClientCredentials",
    })
  })
}

const updateConnector = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  patch: UpdateConnectorInput,
): Promise<ConnectorDetail> => {
  if (patch.baseUrl !== undefined) {
    await assertAllowedUrl("baseUrl", patch.baseUrl)
  }
  return await withConnectorsLock(request, async (target) => {
    const current = await loadMutableConnector(request, target, connectorId)
    const sent = toMetaUpdateInput(current, patch)
    const updated = await callMetaRedacted("write", async () => {
      try {
        return await request.gateway.updateConnector(target, connectorId, sent)
      } catch (error) {
        // Meta's answer has no certificate flag, so a patch that sets it cannot be confirmed by listing.
        if (
          patch.requiresCertificate !== undefined &&
          isMetaBusinessAgentFailure(error) &&
          error.outcomeUnknown
        ) {
          throw metaBusinessAgentOutcomeUnknownException()
        }
        return await reconcileUnknownOutcome(
          error,
          async () =>
            (await request.gateway.listConnectors(target)).filter(
              (connector) => connector.id === connectorId,
            ),
          (connector) => hasSentUpdate(connector, sent),
        )
      }
    })
    return toDetail(updated, null)
  })
}

/** A connection that is already gone is the goal reached. */
const removeConnector = (
  request: MetaBusinessAgentRequest,
  connectorId: string,
): Promise<void> =>
  withConnectorsLock(request, async (target) => {
    if (!(await loadMutableConnectorOrNull(request, target, connectorId))) {
      return
    }
    await callMeta("write", () =>
      deleteIfPresent(() =>
        request.gateway.deleteConnector(target, connectorId),
      ),
    )
  })

/**
 * MCP only. HTTP 200 with an `error` sync means the refresh failed and the
 * previous tools are kept; it is the result, not an error.
 */
const refreshConnectorTools = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
): Promise<ConnectorMcpSync> =>
  withConnectorsLock(request, async (target) => {
    const current = await loadMutableConnector(request, target, connectorId)
    if (current.connector_protocol !== "MCP") {
      throw validationException(
        "connectorId",
        "Only MCP connections have tools to refresh",
      )
    }
    const refreshed = await callMeta("write", () =>
      request.gateway.refreshConnectorMcpTools(target, connectorId),
    )
    const sync = toMcpSync(refreshed.mcp_tool_sync)
    if (!sync) {
      throw metaBusinessAgentUnexpectedResponseException()
    }
    return sync
  })

/** Custom connections: their credentials, certificates and tool refresh. */
export const metaBusinessAgentConnectorOperations = {
  listConnectors,
  getConnector,
  createConnector,
  updateConnector,
  removeConnector,
  refreshConnectorTools,
}
