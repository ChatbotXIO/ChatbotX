/**
 * Catalog tools of the Claude profile: search, describe and run the public
 * operations that are not tools of their own. Served only when
 * `CHATBOTX_MCP_CLAUDE_CATALOG` is not "off".
 *
 * The boundary that matters: `api_read` is advertised read-only, so it must
 * never send a request that changes data.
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

export const CLAUDE_CATALOG_TOOLS = [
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
    inputSchema: {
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
    },
  },
]

const CATALOG_TOOL_NAMES: ReadonlySet<string> = new Set(
  CLAUDE_CATALOG_TOOLS.map((tool) => tool.name),
)

export const isClaudeCatalogTool = (name: string): boolean =>
  CATALOG_TOOL_NAMES.has(name)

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
const reachesAnotherRoute = (
  tool: DynamicTool,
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
  return errorResult(`Unknown tool: ${name}`)
}
