import { env } from "../env"
import { fetchWithTimeout } from "../http"
import {
  type DynamicTool,
  getCachedSpec,
  getCachedTools,
} from "../openapi-loader"
import { TRANSPORT_ONLY_RESPONSE_PROPERTIES } from "../profiles/transport-only-fields"
import { enforceHitlGate } from "./hitl-gate"

const NO_BODY_METHODS = new Set(["GET", "HEAD"])

const EMAIL_PATTERN = /^[\w.+-]+@[\w-]+\.[\w.]+$/u
const PHONE_PATTERN = /^\+\d{6,}$/u
const LOCAL_PHONE_PATTERN = /^0\d{8,}$/u
const NUMERIC_ID_PATTERN = /^\d+$/u
const MAX_BARE_ID_LENGTH = 10
const PREFIXED_IDENTIFIER_PATTERN = /^(id|email|phone):/u
const TRAILING_COLON_PATTERN = /:$/u

/**
 * Contact-facing tools accept a prefixed identifier (`id:123`,
 * `email:ada@example.com`, `phone:+841234567890`) — see
 * `apps/builder/src/features/contacts/api/public/tags.ts` and siblings.
 * Agents often pass a bare value instead, which the API then rejects with a
 * 404 `notFoundException`. The shape is unambiguous — an email has an `@`, a
 * phone number starts with `+` or `0` and is otherwise all digits, and a
 * short bare numeric string is an id — so auto-prefixing removes preventable
 * failures without guessing at anything semantically unclear. A value that
 * already carries a recognized prefix, or matches none of the three shapes
 * (e.g. a display name), is passed through unchanged so the API's real
 * validation error still surfaces.
 */
function withNormalizedIdentifier(value: unknown): unknown {
  if (typeof value !== "string") {
    return value
  }
  if (PREFIXED_IDENTIFIER_PATTERN.test(value)) {
    return value
  }
  if (EMAIL_PATTERN.test(value)) {
    return `email:${value}`
  }
  if (PHONE_PATTERN.test(value) || LOCAL_PHONE_PATTERN.test(value)) {
    return `phone:${value}`
  }
  if (NUMERIC_ID_PATTERN.test(value) && value.length < MAX_BARE_ID_LENGTH) {
    return `id:${value}`
  }
  return value
}

/**
 * Applies `withNormalizedIdentifier` to every argument literally named
 * `identifier` — the consistent parameter name every contact-identifier
 * tool uses, in both path params (`contacts.get`) and body fields
 * (`contacts.addTagsByName`). Every other argument passes through
 * untouched; this never rewrites ids, emails, or phone numbers under a
 * different key.
 */
export function normalizeToolArguments(
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!("identifier" in args)) {
    return args
  }
  return {
    ...args,
    identifier: withNormalizedIdentifier(args.identifier),
  }
}

const schemaAllowsNull = (schema: unknown): boolean => {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return false
  }
  const { anyOf, type } = schema as { anyOf?: unknown; type?: unknown }
  return (
    type === "null" ||
    (Array.isArray(anyOf) && anyOf.some((option) => schemaAllowsNull(option)))
  )
}

const applyNullableRequiredDefaults = (
  tool: DynamicTool,
  args: Record<string, unknown>,
): Record<string, unknown> => {
  let normalizedArguments = args
  for (const key of tool.inputSchema.required ?? []) {
    if (
      args[key] === undefined &&
      schemaAllowsNull(tool.inputSchema.properties[key])
    ) {
      if (normalizedArguments === args) {
        normalizedArguments = { ...args }
      }
      normalizedArguments[key] = null
    }
  }
  return normalizedArguments
}

const preflightArgumentError = (
  tool: DynamicTool,
  args: Record<string, unknown>,
): string | undefined => {
  const missing = (tool.inputSchema.required ?? []).filter(
    (key) =>
      args[key] === undefined ||
      (args[key] === null &&
        !schemaAllowsNull(tool.inputSchema.properties[key])),
  )
  if (missing.length === 0) {
    return
  }
  const declaredKeys = new Set(Object.keys(tool.inputSchema.properties))
  const suspectedWrapper = ["body", "params", "input"].find((key) => {
    const value = args[key]
    return (
      !declaredKeys.has(key) &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
    )
  })
  const missingList = missing.join(", ")
  return suspectedWrapper
    ? `Missing required field(s): ${missingList}. Arguments must be a flat object matching inputSchema — found a "${suspectedWrapper}" wrapper instead of passing its fields at the top level.`
    : `Missing required field(s): ${missingList}. See the tool's inputSchema for the full shape.`
}

const prepareToolArguments = (
  tool: DynamicTool,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> => applyNullableRequiredDefaults(tool, rawArgs)

const appendQueryParam = (
  params: URLSearchParams,
  key: string,
  value: unknown,
): void => {
  if (value === undefined || value === null) {
    return
  }

  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      appendQueryParam(params, `${key}[${index}]`, item)
    }
    return
  }

  if (typeof value === "object") {
    for (const [childKey, childValue] of Object.entries(value)) {
      appendQueryParam(params, `${key}[${childKey}]`, childValue)
    }
    return
  }

  params.append(key, String(value))
}

const buildQueryString = (params: URLSearchParams): string => {
  const queryString = params.toString()
  return queryString ? `?${queryString}` : ""
}

export type RequestCredentials = {
  token: string
  workspaceId?: string
}

export type ToolCallResult = {
  content: Array<{ type: "text"; text: string }>
  isError?: boolean
}

const successfulResponseContentTypes = new WeakMap<ToolCallResult, string>()

export const errorResult = (text: string): ToolCallResult => ({
  content: [{ text, type: "text" }],
  isError: true,
})

export const jsonResult = (value: unknown): ToolCallResult => ({
  content: [{ text: JSON.stringify(value, null, 2), type: "text" }],
})

/** The request shape of one API operation, shared by every MCP profile. */
export type ApiRequestSpec = {
  /** Fixed body fields sent before the caller's arguments. */
  adapterBody?: Record<string, unknown>
  baseUrl: string
  bodyParamNames: string[]
  method: string
  pathParamNames: string[]
  pathTemplate: string
  queryParamNames: string[]
}

export type SentApiRequest =
  | { invalidPathParam: string }
  | { response: Response }

/**
 * `encodeURIComponent` leaves `.` and `..` intact, and URL parsing then
 * collapses them (`/v1/contacts/..` → `/v1`), sending the call to another
 * route than the one reviewed and confirmed. Such a value is no valid id.
 */
const isUnsafePathSegment = (value: string): boolean =>
  value === "" || value === "." || value === ".."

/**
 * Builds the URL, query and JSON body for `spec` from `args` and sends it with
 * the caller's credentials. Network errors and timeouts are thrown.
 */
export const sendApiRequest = async (
  spec: ApiRequestSpec,
  args: Record<string, unknown>,
  credentials: RequestCredentials,
): Promise<SentApiRequest> => {
  let path = spec.pathTemplate
  for (const paramName of spec.pathParamNames) {
    const value = args[paramName]
    if (
      value === undefined ||
      value === null ||
      isUnsafePathSegment(String(value).trim())
    ) {
      return { invalidPathParam: paramName }
    }
    path = path.replace(`{${paramName}}`, encodeURIComponent(String(value)))
  }

  const queryParams = new URLSearchParams()
  for (const key of spec.queryParamNames) {
    appendQueryParam(queryParams, key, args[key])
  }

  const callerBody = Object.fromEntries(
    spec.bodyParamNames
      .filter((key) => args[key] !== undefined)
      .map((key) => [key, args[key]]),
  )
  // Fixed adapter fields win: a caller argument never overrides them.
  const body = { ...callerBody, ...spec.adapterBody }
  const sendBody =
    !NO_BODY_METHODS.has(spec.method) && spec.bodyParamNames.length > 0

  const response = await fetchWithTimeout(
    `${spec.baseUrl}${path}${buildQueryString(queryParams)}`,
    {
      body: sendBody ? JSON.stringify(body) : undefined,
      headers: {
        Authorization: `Bearer ${credentials.token}`,
        "Content-Type": "application/json",
        ...(credentials.workspaceId
          ? { "x-workspace-id": credentials.workspaceId }
          : {}),
      },
      method: spec.method,
    },
    env.CHATBOTX_HTTP_TIMEOUT_MS,
  )
  return { response }
}

type PreviewReadFilter = (candidate: DynamicTool) => boolean

const PATH_PARAM_PATTERN = /^\{(.+)\}$/u

/**
 * The GET read for a confirmation's current state: the spec's closest GET
 * route whose template is a prefix of the tool's, has a path parameter, and
 * takes only parameters the tool has. Routes come from the spec, not the
 * loaded tools, so a closest GET the loader dropped (deprecated, duplicate
 * name) is still the closest. A refused read ends the search: a parent's GET
 * (often a list) is not the current state of what is being changed. Refused
 * are a route with no loaded tool, a GET with its own confirmation step
 * (nothing with side effects runs before approval) and one `isAllowed`
 * rejects.
 */
const findCurrentStateTool = (
  tool: DynamicTool,
  isAllowed: PreviewReadFilter = () => true,
): DynamicTool | undefined => {
  const paths = getCachedSpec()?.paths ?? {}
  const pathSegments = tool.pathTemplate.split("/")
  for (
    let segmentCount = pathSegments.length;
    segmentCount > 1;
    segmentCount -= 1
  ) {
    const prefixSegments = pathSegments.slice(0, segmentCount)
    const prefix = prefixSegments.join("/")
    const paramNames = prefixSegments.flatMap((segment) => {
      const name = PATH_PARAM_PATTERN.exec(segment)?.[1]
      return name === undefined ? [] : [name]
    })
    if (
      paths[prefix]?.get &&
      paramNames.length > 0 &&
      paramNames.every((name) => tool.pathParamNames.includes(name))
    ) {
      const candidate = getCachedTools().find(
        (cached) => cached.method === "GET" && cached.pathTemplate === prefix,
      )
      return candidate &&
        candidate.hitlPolicy === "none" &&
        isAllowed(candidate)
        ? candidate
        : undefined
    }
  }
}

/** Drops the state tool's transport-only top-level keys from its body. */
const omitTransportOnlyStateFields = (
  stateTool: DynamicTool,
  state: unknown,
): unknown => {
  const omitted = TRANSPORT_ONLY_RESPONSE_PROPERTIES[stateTool.name]
  if (
    !omitted ||
    state === null ||
    typeof state !== "object" ||
    Array.isArray(state)
  ) {
    return state
  }
  return Object.fromEntries(
    Object.entries(state).filter(([key]) => !omitted.includes(key)),
  )
}

const firstLine = (value: string): string =>
  value.split("\n")[0]?.replace(TRAILING_COLON_PATTERN, "") ?? "unknown failure"

const getCurrentState = async (props: {
  args: Record<string, unknown>
  credentials: RequestCredentials
  previewReadFilter?: PreviewReadFilter
  tool: DynamicTool
}): Promise<{ state: unknown } | { unavailable: string }> => {
  const stateTool = findCurrentStateTool(props.tool, props.previewReadFilter)
  if (!stateTool) {
    return { unavailable: "no read operation" }
  }

  const stateArgs = Object.fromEntries(
    stateTool.pathParamNames.map((name) => [name, props.args[name]]),
  )
  const stateResult = await executeTool(stateTool, stateArgs, props.credentials)
  if (stateResult.isError) {
    return {
      unavailable: firstLine(stateResult.content[0]?.text ?? "unknown failure"),
    }
  }
  if (
    !successfulResponseContentTypes
      .get(stateResult)
      ?.includes("application/json")
  ) {
    return { unavailable: "non-JSON body" }
  }

  try {
    return {
      state: omitTransportOnlyStateFields(
        stateTool,
        JSON.parse(stateResult.content[0]?.text ?? ""),
      ),
    }
  } catch {
    return { unavailable: "non-JSON body" }
  }
}

export type ExecuteToolOptions = {
  /**
   * Return `CONFIRMATION_REQUIRED` as a usual result instead of a tool error.
   * A pending approval is not a failure; connector profiles (Claude) set this
   * so clients show it to the user rather than treat it as a broken call.
   */
  confirmationAsResult?: boolean
  /**
   * Which GET operations may be read for the confirmation's current state.
   * All of them when not set.
   */
  previewReadFilter?: PreviewReadFilter
}

/**
 * Fires the HTTP request a `DynamicTool` describes. Shared by the normal
 * `tools/call` path (`create-mcp-server.ts`) and `call_tool`
 * (`meta-tools.ts`) — the latter looks a tool up outside `tools/list`'s
 * `visibility: "default"` filter, but execution is identical either way.
 */
export async function executeTool(
  tool: DynamicTool,
  rawArgs: Record<string, unknown>,
  credentials: RequestCredentials,
  options: ExecuteToolOptions = {},
): Promise<ToolCallResult> {
  const preparedArguments = prepareToolArguments(tool, rawArgs)
  const preflightError = preflightArgumentError(tool, preparedArguments)
  if (preflightError) {
    return errorResult(preflightError)
  }

  let args = normalizeToolArguments(preparedArguments)
  try {
    const hitlGate = await enforceHitlGate({
      args,
      getCurrentState: async () =>
        await getCurrentState({
          args,
          credentials,
          previewReadFilter: options.previewReadFilter,
          tool,
        }),
      tool,
    })
    if (hitlGate.failure) {
      return options.confirmationAsResult
        ? jsonResult(hitlGate.failure)
        : errorResult(JSON.stringify(hitlGate.failure, null, 2))
    }
    args = hitlGate.args
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown confirmation error"
    return errorResult(`Confirmation failed: ${message}`)
  }

  try {
    const sent = await sendApiRequest(tool, args, credentials)
    if ("invalidPathParam" in sent) {
      return errorResult(
        `Missing or invalid path parameter: ${sent.invalidPathParam}`,
      )
    }
    const { response } = sent

    let result: unknown
    const contentType = response.headers.get("content-type") ?? ""
    if (contentType.includes("application/json")) {
      result = await response.json()
    } else {
      result = await response.text()
    }

    if (!response.ok) {
      return errorResult(
        `Error ${response.status}:\n${JSON.stringify(result, null, 2)}`,
      )
    }

    const toolResult = jsonResult(result)
    successfulResponseContentTypes.set(toolResult, contentType)
    return toolResult
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return errorResult(error.message)
    }
    const message = error instanceof Error ? error.message : "Unknown error"
    return errorResult(`Request failed: ${message}`)
  }
}
