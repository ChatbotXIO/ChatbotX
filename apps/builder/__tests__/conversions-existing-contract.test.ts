// @vitest-environment node

import { OpenAPIGenerator } from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeAll, describe, expect, test, vi } from "vitest"
import { pathAndMethodToCommandName } from "../../cli/src/openapi-loader"

// Same stubs as public-spec-operations.test.ts: only route metadata is read.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

/**
 * The routes the Conversions work extends only additively (or not at all): the
 * contact meta-capi send and its read, `/v1/ads/*`, `/v1/google-ads/*` and every
 * channel `capi*` route. Each is pinned as a readable structure: where it lives
 * (method, path, operationId, CLI command), what it takes (parameters and every
 * request property path, `*` = required), what it returns (every response
 * property path per status) and which errors it declares beyond the shared ones.
 * A renamed or removed field, a changed status or a dropped error shows up as a
 * snapshot diff that has to be reviewed; an additive change updates the
 * snapshot deliberately.
 */
const CHANNEL_CAPI_PATH =
  /^\/v1\/(whatsapp|messenger|instagram)-channels\/\{id\}\/capi/

const isPinnedPath = (path: string): boolean =>
  path === "/v1/contacts/{identifier}/meta-capi-events" ||
  path === "/v1/meta-capi-events/{id}" ||
  path.startsWith("/v1/ads/") ||
  path.startsWith("/v1/google-ads/") ||
  CHANNEL_CAPI_PATH.test(path)

type Schema = {
  $ref?: string
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  allOf?: Schema[]
  anyOf?: Schema[]
  oneOf?: Schema[]
  type?: string | string[]
  enum?: unknown[]
  const?: unknown
}

const MAX_DEPTH = 6
const WORD_START = /^\w/
const TRAILING_REQUIRED_MARK = /\*$/

/** Every property path of a schema, `[]` for array items, `*` after a required one, enums inline. */
function propertyPaths(
  schema: Schema | undefined,
  components: Record<string, Schema>,
  prefix: string,
  seen: Set<string>,
  depth: number,
  out: Set<string>,
): void {
  if (!schema || depth > MAX_DEPTH) {
    return
  }
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop() ?? ""
    if (seen.has(name)) {
      return
    }
    propertyPaths(
      components[name],
      components,
      prefix,
      new Set([...seen, name]),
      depth,
      out,
    )
    return
  }
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    const required = schema.required?.includes(key) ? "*" : ""
    const path = `${prefix}${prefix ? "." : ""}${key}${required}`
    out.add(path)
    propertyPaths(
      child,
      components,
      path.replace(TRAILING_REQUIRED_MARK, ""),
      seen,
      depth + 1,
      out,
    )
  }
  if (schema.items) {
    propertyPaths(schema.items, components, `${prefix}[]`, seen, depth + 1, out)
  }
  // `allOf` is one object spread over parts, so it merges; `anyOf` / `oneOf` are
  // alternatives, so each branch is recorded under its own marker and a union
  // cannot read as one object that has every branch's fields.
  for (const branch of schema.allOf ?? []) {
    propertyPaths(branch, components, prefix, seen, depth + 1, out)
  }
  for (const kind of ["anyOf", "oneOf"] as const) {
    for (const [index, branch] of (schema[kind] ?? []).entries()) {
      const branchPaths = new Set<string>()
      propertyPaths(branch, components, "", seen, depth + 1, branchPaths)
      for (const path of branchPaths) {
        const joiner = WORD_START.test(path) ? "." : ""
        out.add(`${prefix}<${kind}#${index}>${joiner}${path}`)
      }
    }
  }
  if (schema.const !== undefined) {
    out.add(`${prefix} = ${String(schema.const)}`)
  }
  if (schema.enum) {
    out.add(`${prefix} = ${schema.enum.map(String).sort().join("|")}`)
  }
}

type Operation = {
  operationId?: string
  parameters?: { name: string; in: string; required?: boolean }[]
  requestBody?: { content?: Record<string, { schema?: Schema }> }
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>
}

type ProcedureDefinition = {
  route?: { method?: string; path?: string }
  errorMap?: Record<string, { status?: number }>
}

/** The `{ code: status }` each route declares, keyed `METHOD path`, from the router itself. */
function collectErrorCodes(
  node: unknown,
  out: Map<string, string[]>,
  shared: ReadonlySet<string>,
): void {
  if (!node || typeof node !== "object") {
    return
  }
  const def = (node as Record<string, ProcedureDefinition | undefined>)["~orpc"]
  if (def?.errorMap && def.route?.path) {
    const key = `${(def.route.method ?? "POST").toUpperCase()} ${def.route.path}`
    out.set(
      key,
      Object.entries(def.errorMap)
        .filter(([code]) => !shared.has(code))
        .map(([code, entry]) => `${code}:${entry.status}`)
        .sort(),
    )
    return
  }
  for (const child of Object.values(node)) {
    collectErrorCodes(child, out, shared)
  }
}

let pinned: Record<string, unknown>

beforeAll(async () => {
  const { publicRouter } = await import("@/routers/public")
  const { publicSpecGenerateOptions } = await import("@/lib/orpc/public-spec")
  const { commonApiErrors, possibleIdempotencyErrors } = await import(
    "@/lib/orpc/orpc-error-helper"
  )
  const spec = await new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  }).generate(publicRouter, publicSpecGenerateOptions("conversions-contract"))
  const components = (spec.components?.schemas ?? {}) as Record<string, Schema>

  const errorCodes = new Map<string, string[]>()
  collectErrorCodes(
    publicRouter,
    errorCodes,
    new Set([
      ...Object.keys(commonApiErrors),
      ...Object.keys(possibleIdempotencyErrors),
    ]),
  )

  pinned = {}
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    if (!isPinnedPath(path)) {
      continue
    }
    for (const [method, raw] of Object.entries(methods ?? {})) {
      const operation = raw as Operation
      const request = new Set<string>()
      propertyPaths(
        operation.requestBody?.content?.["application/json"]?.schema,
        components,
        "",
        new Set(),
        0,
        request,
      )
      const responses: Record<string, string[]> = {}
      for (const [status, response] of Object.entries(
        operation.responses ?? {},
      )) {
        if (!status.startsWith("2")) {
          continue
        }
        const out = new Set<string>()
        propertyPaths(
          response.content?.["application/json"]?.schema,
          components,
          "",
          new Set(),
          0,
          out,
        )
        responses[status] = [...out].sort()
      }
      pinned[`${operation.operationId} ${method.toUpperCase()} ${path}`] = {
        cli: pathAndMethodToCommandName(path, method),
        parameters: (operation.parameters ?? [])
          .map(
            ({ name, in: place, required }) =>
              `${place}:${name}${required ? "*" : ""}`,
          )
          .sort(),
        request: [...request].sort(),
        responses,
        errors: errorCodes.get(`${method.toUpperCase()} ${path}`) ?? [],
      }
    }
  }
}, 120_000)

describe("routes the Conversions work must not break", () => {
  test("the contact send, the Ads, Google Ads and channel capi operations keep their contract", () => {
    expect(Object.keys(pinned).length).toBeGreaterThan(20)
    expect(pinned).toMatchSnapshot()
  })
})
