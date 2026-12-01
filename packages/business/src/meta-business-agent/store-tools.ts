import type {
  ApiKeyConfig,
  Connector,
  ConnectorTool,
  CreateConnectorInput,
  CreateConnectorToolInput,
  RequestDefinition,
} from "@chatbotx.io/integration-meta-business-agent"

/** Neutral on purpose: the merchant sees this name nowhere but in Meta's console. */
export const STORE_CONNECTOR_NAME = "store_catalog"
const STORE_CONNECTOR_DESCRIPTION =
  "Read-only access to the store's products and opening hours"

/** Meta injects the issued token as `Authorization: Bearer <token>` on every tool call. */
const STORE_AUTH_HEADER_NAME = "Authorization"
const STORE_AUTH_HEADER_PREFIX = "Bearer "

export const STORE_SMOKE_TEST_TOOL_NAME = "get_store_info"

/**
 * The tools Meta's agent calls against `app/api/external-agent/v1/*`. The
 * request shape follows Meta's connector-tools reference; the `get_product`
 * path-parameter shape follows the official reference and awaits the live probe.
 */
export const STORE_TOOL_DEFINITIONS: readonly CreateConnectorToolInput[] = [
  {
    name: "search_products",
    description:
      "Search the store's products by keyword. Use when a customer asks whether you sell something, its price or stock.",
    request_definition: {
      method: "GET",
      path: "/api/external-agent/v1/products",
      query_parameters: {
        q: {
          type: "string",
          description: "Words from the customer's question",
          required: true,
        },
        limit: {
          type: "integer",
          description: "Max results, 1-10",
          required: false,
        },
      },
    },
    user_auth_required: false,
  },
  {
    name: "get_product",
    description:
      "Get one product's details, variants and stock by id from search_products.",
    request_definition: {
      method: "GET",
      path: "/api/external-agent/v1/products/{productId}",
      path_parameters: {
        productId: {
          type: "string",
          description: "Product id from search_products",
        },
      },
    },
    user_auth_required: false,
  },
  {
    name: STORE_SMOKE_TEST_TOOL_NAME,
    description:
      "Get store opening hours, whether it is open now, address, payment and delivery options.",
    request_definition: {
      method: "GET",
      path: "/api/external-agent/v1/store",
    },
    user_auth_required: false,
  },
]

export const buildStoreApiKeyConfig = (token: string): ApiKeyConfig => ({
  headers: [
    {
      field_name: STORE_AUTH_HEADER_NAME,
      value: token,
      prefix: STORE_AUTH_HEADER_PREFIX,
    },
  ],
})

export const buildStoreConnectorInput = (input: {
  baseUrl: string
  token: string
}): CreateConnectorInput => ({
  name: STORE_CONNECTOR_NAME,
  description: STORE_CONNECTOR_DESCRIPTION,
  base_url: input.baseUrl,
  auth_type: "API_KEY",
  connector_protocol: "HTTP",
  auth_config: { api_key: buildStoreApiKeyConfig(input.token) },
})

const hasStoreAuthHeader = (connector: Connector): boolean =>
  connector.auth_type === "API_KEY" &&
  (connector.auth_config?.api_key?.headers ?? []).some(
    (header) =>
      header.field_name === STORE_AUTH_HEADER_NAME &&
      header.prefix === STORE_AUTH_HEADER_PREFIX,
  )

type ParameterMap = RequestDefinition["query_parameters"]

const isEmpty = (value: object | null | undefined): boolean =>
  !value || Object.keys(value).length === 0

/**
 * The same parameters: names, types and, where the definition states it, the
 * `required` flag (a missing flag reads as `false`); no parameter bound to a
 * fixed value, which would change what the agent can send.
 */
const hasSameParameters = (
  expected: ParameterMap,
  actual: ParameterMap,
): boolean => {
  const wanted = Object.entries(expected ?? {})
  const found = actual ?? {}
  return (
    Object.keys(found).length === wanted.length &&
    wanted.every(([name, definition]) => {
      const parameter = found[name]
      return (
        parameter !== undefined &&
        parameter.type === definition.type &&
        (definition.required === undefined ||
          Boolean(parameter.required) === definition.required) &&
        isEmpty(parameter.binding)
      )
    })
  )
}

/**
 * Everything that decides what a call does must match: method, path, path and
 * query parameters, no extra headers or body, the user-auth requirement and no
 * response transformation. A description is only prose and is not compared.
 */
const matchesToolDefinition = (
  definition: CreateConnectorToolInput,
  tool: ConnectorTool,
): boolean => {
  const expected = definition.request_definition
  const actual = tool.request_definition
  return (
    definition.name === tool.name &&
    expected.method === actual.method &&
    expected.path === actual.path &&
    hasSameParameters(expected.path_parameters, actual.path_parameters) &&
    hasSameParameters(expected.query_parameters, actual.query_parameters) &&
    isEmpty(actual.headers) &&
    isEmpty(actual.body) &&
    definition.user_auth_required === tool.user_auth_required &&
    isEmpty(tool.user_auth_action_config) &&
    isEmpty(tool.transformation_spec)
  )
}

const isStoreToolDefinition = (tool: ConnectorTool): boolean =>
  STORE_TOOL_DEFINITIONS.some((definition) =>
    matchesToolDefinition(definition, tool),
  )

/**
 * Whether a connector Meta already holds under our name is ours to take over:
 * the same base URL, the same `Authorization: Bearer` key header, and only tools
 * whose full definition matches `STORE_TOOL_DEFINITIONS` (missing ones are
 * created afterwards; a tool with the right name but a broken definition would
 * be skipped and fail at call time, so it is refused). Anything else belongs to
 * someone else and is never adopted, and never repaired silently.
 */
export const isCompatibleStoreConnector = (input: {
  connector: Connector
  tools: ConnectorTool[]
  baseUrl: string
}): boolean =>
  input.connector.base_url === input.baseUrl &&
  hasStoreAuthHeader(input.connector) &&
  input.tools.every(isStoreToolDefinition)
