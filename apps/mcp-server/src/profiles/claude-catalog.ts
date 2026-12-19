/**
 * Catalog tools of the Claude profile: search, describe and run the public
 * operations that are not tools of their own, split by risk so no tool
 * accepts both safe and unsafe methods.
 *
 * `CHATBOTX_MCP_CLAUDE_CATALOG`:
 * - "off": none of these tools;
 * - "read": `api_search`, `api_describe` and `api_read` (read-only);
 * - "write": those plus `api_write` (creates and updates) and `api_delete`
 *   (deletes), both destructive and both behind the `_confirm` step.
 *
 * The boundaries that matter: `api_read` is advertised read-only, so it must
 * never send a request that changes data; `api_write` never runs a read or a
 * delete; `api_delete` runs nothing but a delete. Whether an operation is a
 * delete is decided by the builder (`x-mcp.deleteOperation`) or its HTTP
 * method. A delete needs the user's approval like any change and runs only
 * within the user's own permissions; a read-only token cannot delete.
 */
import {
  type DynamicTool,
  getCachedSpec,
  getCachedTools,
  isVisibleForScope,
} from "../openapi-loader"
import {
  errorResult,
  executeTool,
  jsonResult,
  type RequestCredentials,
  type ToolCallResult,
} from "../server/execute-tool"
import { expandSearchQuery, looksNonEnglish } from "../server/search/normalize"
import { distinctResourceGroups, rankTools } from "../server/search/rank"
import type { TokenIntrospection } from "../token-introspection"
import { CLAUDE_API_TOOLS, CLAUDE_EXCLUDED_TOOLS } from "./claude-contract"
import { createDescriptionFilter } from "./description-filter"

type OperationKind = "read" | "write" | "delete"

/**
 * A delete stays a delete even when its route is wrongly marked read-only, and
 * an HTTP DELETE is a delete whatever its metadata says. A read-only route
 * that is also destructive or needs an outbound/destructive confirmation has
 * side effects, so it counts as a write.
 */
const operationKind = (
  tool: Pick<
    DynamicTool,
    "annotations" | "deleteOperation" | "hitlPolicy" | "method"
  >,
): OperationKind => {
  if (tool.deleteOperation || tool.method === "DELETE") {
    return "delete"
  }
  const { readOnlyHint, destructiveHint } = tool.annotations
  const gated =
    tool.hitlPolicy === "confirm_outbound" ||
    tool.hitlPolicy === "confirm_destructive"
  return readOnlyHint && !destructiveHint && !gated ? "read" : "write"
}

const TOOL_FOR_KIND: Record<OperationKind, string> = {
  read: "api_read",
  write: "api_write",
  delete: "api_delete",
}

const PROFILE_TOOL_NAMES: ReadonlySet<string> = new Set(CLAUDE_API_TOOLS)
const EXCLUDED_TOOL_NAMES: ReadonlySet<string> = new Set(CLAUDE_EXCLUDED_TOOLS)

/** The operations these tools may find, describe or run for this caller. */
const catalogOperations = (
  introspection: TokenIntrospection | null,
): DynamicTool[] =>
  getCachedTools().filter(
    (tool) =>
      !(
        tool.explicitlyHidden ||
        PROFILE_TOOL_NAMES.has(tool.name) ||
        EXCLUDED_TOOL_NAMES.has(tool.name)
      ) && isVisibleForScope(tool, introspection),
  )

/**
 * The GETs a confirmation may read for its current state: reads only (nothing
 * with side effects runs before approval) that this connection serves.
 */
export const previewReadFilter =
  (level: ClaudeCatalogLevel) =>
  (tool: DynamicTool): boolean =>
    operationKind(tool) === "read" &&
    (PROFILE_TOOL_NAMES.has(tool.name) ||
      (level !== "off" &&
        !(tool.explicitlyHidden || EXCLUDED_TOOL_NAMES.has(tool.name))))

/** Descriptions may only point at operations the caller can reach. */
const filterFor = (catalog: DynamicTool[]) =>
  createDescriptionFilter(
    new Set([...PROFILE_TOOL_NAMES, ...catalog.map((tool) => tool.name)]),
  )

const readOnlyAnnotations = (title: string, openWorldHint: boolean) => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint,
})

const NAME_PROPERTY = {
  type: "string",
  description: "Exact operation name returned by api_search.",
}

const RUN_INPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    name: NAME_PROPERTY,
    arguments: {
      type: "object",
      description:
        "Flat object matching the operation's inputSchema; omit it for an operation without input.",
    },
  },
  required: ["name"],
}

const destructiveAnnotations = (title: string) => ({
  title,
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
})

const READ_TOOLS = [
  {
    name: "api_search",
    annotations: readOnlyAnnotations("Search operations", false),
    description:
      "Find workspace operations that have no tool of their own. Search in English with one action and one resource, then read the input schema with api_describe. Never runs an operation.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description:
            'One action plus one resource, for example "list tags". An exact operation name also works.',
        },
        limit: {
          type: "number",
          description: "Max results (default 10, max 25).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "api_describe",
    annotations: readOnlyAnnotations("Describe operation", false),
    description:
      "Get the input schema of one operation found by api_search, its kind (read, write or delete) and the tool that runs it. Never runs the operation.",
    inputSchema: {
      type: "object" as const,
      properties: { name: NAME_PROPERTY },
      required: ["name"],
    },
  },
  {
    name: "api_read",
    annotations: readOnlyAnnotations("Read data", true),
    description:
      "Run one read operation found by api_search. It refuses any operation that changes or deletes data. Check the input schema with api_describe first.",
    inputSchema: RUN_INPUT_SCHEMA,
  },
]

const WRITE_TOOL = {
  name: "api_write",
  annotations: destructiveAnnotations("Create or update data"),
  description:
    "Run one create or update operation found by api_search. It refuses reads and deletes. The first call returns CONFIRMATION_REQUIRED; repeat it with `_confirm: true` inside `arguments` only after the user approves.",
  inputSchema: RUN_INPUT_SCHEMA,
}

const DELETE_TOOL = {
  name: "api_delete",
  annotations: destructiveAnnotations("Delete data"),
  description:
    "Run one delete operation found by api_search. It refuses everything else. The first call returns CONFIRMATION_REQUIRED; repeat it with `_confirm: true` inside `arguments` only after the user approves. It runs only within the user's own permissions.",
  inputSchema: RUN_INPUT_SCHEMA,
}

type ClaudeCatalogLevel = "off" | "read" | "write"

const TOOL_NAMES_BY_LEVEL: Record<ClaudeCatalogLevel, ReadonlySet<string>> = {
  off: new Set(),
  read: new Set(READ_TOOLS.map((tool) => tool.name)),
  write: new Set(
    [...READ_TOOLS, WRITE_TOOL, DELETE_TOOL].map((tool) => tool.name),
  ),
}

/**
 * The catalog tools `tools/list` shows for the flag level. A read-only token
 * gets no `api_write`; `api_delete` is hidden only when the token is known to
 * be unable to delete (an older builder that does not say is treated as
 * able: the API still refuses the delete).
 */
export const listClaudeCatalogTools = (
  level: ClaudeCatalogLevel,
  introspection: TokenIntrospection | null,
) => {
  if (level === "off") {
    return []
  }
  if (level === "read") {
    return [...READ_TOOLS]
  }
  return [
    ...READ_TOOLS,
    ...(introspection?.permission === "read_only" ? [] : [WRITE_TOOL]),
    ...(introspection?.canDelete === false ? [] : [DELETE_TOOL]),
  ]
}

/** True when the flag level serves a catalog tool of this name. */
export const isClaudeCatalogTool = (
  name: string,
  level: ClaudeCatalogLevel,
): boolean => TOOL_NAMES_BY_LEVEL[level].has(name)

const DEFAULT_SEARCH_LIMIT = 10
const MAX_SEARCH_LIMIT = 25

const searchOperations = (
  args: Record<string, unknown>,
  catalog: DynamicTool[],
): ToolCallResult => {
  const { query, limit } = args
  if (typeof query !== "string" || query.trim().length === 0) {
    return errorResult("api_search requires a non-empty 'query' string.")
  }
  const cappedLimit =
    typeof limit === "number" && Number.isFinite(limit)
      ? Math.min(Math.max(limit, 1), MAX_SEARCH_LIMIT)
      : DEFAULT_SEARCH_LIMIT
  const filter = filterFor(catalog)
  const matches = rankTools(catalog, query, cappedLimit).map((tool) => ({
    name: tool.name,
    kind: operationKind(tool),
    description: filter.sanitize(tool.description),
  }))

  if (matches.length === 0) {
    const groups = distinctResourceGroups(catalog).join(", ")
    const advice = looksNonEnglish(query)
      ? "Translate the request into one English action plus one resource and search again."
      : "Rephrase in English with one action and one resource."
    return jsonResult({
      matches,
      hint: `No operation matched. ${advice} Resource groups: ${groups}.`,
    })
  }
  if (looksNonEnglish(query) && expandSearchQuery(query) === query) {
    return jsonResult({
      matches,
      hint: "Searching in English (one action plus one resource) usually ranks better.",
    })
  }
  return jsonResult({ matches })
}

/** Exact names only, looked up inside the catalog. */
const findOperation = (
  name: unknown,
  catalog: DynamicTool[],
): { tool: DynamicTool } | { failure: ToolCallResult } => {
  if (typeof name !== "string" || name.length === 0) {
    return { failure: errorResult("A non-empty 'name' string is required.") }
  }
  const tool = catalog.find((candidate) => candidate.name === name)
  if (tool) {
    return { tool }
  }
  return {
    failure: errorResult(
      PROFILE_TOOL_NAMES.has(name)
        ? `"${name}" is a tool of this connection; call it directly.`
        : `Unknown operation: ${name}. Find one with api_search.`,
    ),
  }
}

const describeOperation = (
  tool: DynamicTool,
  catalog: DynamicTool[],
): ToolCallResult => {
  const filter = filterFor(catalog)
  const kind = operationKind(tool)
  return jsonResult({
    name: tool.name,
    kind,
    runWith: TOOL_FOR_KIND[kind],
    description: filter.sanitize(tool.description),
    inputSchema: filter.cleanSchema(tool.inputSchema),
  })
}

const PATH_PARAM_SEGMENT = /^\{(.+)\}$/

const isParamSegment = (segment: string): boolean =>
  PATH_PARAM_SEGMENT.test(segment)

/**
 * The router (rou3) resolves a path to the route whose fixed segments win at
 * the first position where candidates differ, so an id equal to a sibling
 * route's segment (`/things/{id}` with `id: "sync"`, or
 * `/{kind}/export` with `kind: "things"`) would run that route instead. True
 * when the filled path resolves to any route but the tool's own. Every route
 * of the spec counts, including the ones that are no tool (deprecated, hidden,
 * excluded, out of scope) and the reads. Values are percent-encoded when
 * sent, so a `/` in a value cannot add a segment.
 */
export const reachesAnotherRoute = (
  tool: Pick<DynamicTool, "method" | "pathTemplate">,
  args: Record<string, unknown>,
): boolean => {
  const filled = tool.pathTemplate.split("/").map((segment) => {
    const param = PATH_PARAM_SEGMENT.exec(segment)?.[1]
    return param === undefined
      ? segment
      : encodeURIComponent(String(args[param]))
  })
  const method = tool.method.toLowerCase()
  const candidates = Object.entries(getCachedSpec()?.paths ?? {})
    .filter(([, pathItem]) => method in pathItem)
    .map(([pathTemplate]) => pathTemplate.split("/"))
    .filter(
      (parts) =>
        parts.length === filled.length &&
        parts.every(
          (part, index) => part === filled[index] || isParamSegment(part),
        ),
    )
  const rank = (parts: string[]): number[] =>
    parts.map((part) => (isParamSegment(part) ? 1 : 0))
  const winner = candidates.sort((left, right) => {
    const [l, r] = [rank(left), rank(right)]
    const index = l.findIndex((value, at) => value !== r[at])
    return index === -1 ? 0 : (l[index] as number) - (r[index] as number)
  })[0]
  return winner !== undefined && winner.join("/") !== tool.pathTemplate
}

/**
 * Before asking to confirm a write or delete, `executeTool` reads the current
 * state through the GET route whose template is a prefix of the tool's, filled
 * with the same arguments. True when that filled GET would resolve to another
 * route (`DELETE /things/{id}` with `id: "sync"` would read `GET /things/sync`,
 * which may have side effects or be hidden).
 */
export const stateLookupReachesAnotherRoute = (
  tool: DynamicTool,
  args: Record<string, unknown>,
): boolean => {
  const getPaths = Object.entries(getCachedSpec()?.paths ?? {})
    .filter(([, pathItem]) => "get" in pathItem)
    .map(([pathTemplate]) => pathTemplate)
  const segments = tool.pathTemplate.split("/")
  return segments.some((_, index) => {
    const prefix = segments.slice(0, index + 1).join("/")
    return (
      segments.slice(0, index + 1).some(isParamSegment) &&
      getPaths.includes(prefix) &&
      reachesAnotherRoute({ method: "GET", pathTemplate: prefix }, args)
    )
  })
}

type CatalogCallContext = {
  credentials: RequestCredentials
  introspection: TokenIntrospection | null
  /** The profile's response filter; required so no read can skip it. */
  omitTransportOnlyFields: (
    toolName: string,
    result: ToolCallResult,
  ) => ToolCallResult
}

const readOperation = async (
  tool: DynamicTool,
  suppliedArguments: unknown,
  context: CatalogCallContext,
): Promise<ToolCallResult> => {
  const kind = operationKind(tool)
  if (kind !== "read") {
    return errorResult(
      `"${tool.name}" is a ${kind} operation and api_read only reads. It needs ${TOOL_FOR_KIND[kind]}; if that tool is not listed, this connection cannot run it.`,
    )
  }
  const args = suppliedArguments ?? {}
  if (typeof args !== "object" || Array.isArray(args)) {
    return errorResult("api_read 'arguments' must be a JSON object.")
  }
  const toolArguments = args as Record<string, unknown>
  if (reachesAnotherRoute(tool, toolArguments)) {
    return errorResult("Invalid path parameter: it names another operation.")
  }
  return context.omitTransportOnlyFields(
    tool.name,
    // A read has nothing to confirm; a gate would look up "current state"
    // through a path-prefix match that bypasses this catalog's filters.
    await executeTool(
      { ...tool, hitlPolicy: "none" },
      toolArguments,
      context.credentials,
    ),
  )
}

/** The kind each running tool accepts. */
const KIND_FOR_TOOL: Record<string, OperationKind> = {
  api_write: "write",
  api_delete: "delete",
}

/**
 * Runs a write or a delete through the profile's usual `_confirm` step: the
 * first call returns CONFIRMATION_REQUIRED as a normal result. An API refusal
 * (for example a delete the user's permissions do not allow) comes back
 * unchanged.
 */
const changeOperation = async (
  toolName: "api_write" | "api_delete",
  tool: DynamicTool,
  suppliedArguments: unknown,
  context: CatalogCallContext,
): Promise<ToolCallResult> => {
  const kind = operationKind(tool)
  if (kind !== KIND_FOR_TOOL[toolName]) {
    const runs = toolName === "api_write" ? "creates and updates" : "deletes"
    return errorResult(
      `"${tool.name}" is a ${kind} operation and ${toolName} only ${runs}. It needs ${TOOL_FOR_KIND[kind]}; if that tool is not listed, this connection cannot run it.`,
    )
  }
  // Known to be refused by the API: do not ask the user to approve it.
  if (kind === "delete" && context.introspection?.canDelete === false) {
    return errorResult("This connection cannot delete data.")
  }
  const args = suppliedArguments ?? {}
  if (typeof args !== "object" || Array.isArray(args)) {
    return errorResult(`${toolName} 'arguments' must be a JSON object.`)
  }
  const toolArguments = args as Record<string, unknown>
  if (
    reachesAnotherRoute(tool, toolArguments) ||
    stateLookupReachesAnotherRoute(tool, toolArguments)
  ) {
    return errorResult("Invalid path parameter: it names another operation.")
  }
  return context.omitTransportOnlyFields(
    tool.name,
    await executeTool(
      // These tools always ask first, even for a route that opts out of the
      // confirmation step (`hitlPolicy: "none"` on a write).
      tool.hitlPolicy === "none"
        ? { ...tool, hitlPolicy: "confirm_diff" }
        : tool,
      toolArguments,
      context.credentials,
      {
        confirmationAsResult: true,
        previewReadFilter: previewReadFilter("write"),
      },
    ),
  )
}

export const handleClaudeCatalogCall = async (
  name: string,
  args: Record<string, unknown>,
  context: CatalogCallContext,
): Promise<ToolCallResult> => {
  const catalog = catalogOperations(context.introspection)
  if (name === "api_search") {
    return searchOperations(args, catalog)
  }
  const found = findOperation(args.name, catalog)
  if ("failure" in found) {
    return found.failure
  }
  if (name === "api_describe") {
    return describeOperation(found.tool, catalog)
  }
  if (name === "api_read") {
    return await readOperation(found.tool, args.arguments, context)
  }
  if (name === "api_write" || name === "api_delete") {
    return await changeOperation(name, found.tool, args.arguments, context)
  }
  return errorResult(`Unknown tool: ${name}`)
}
