// @vitest-environment node

import { OpenAPIGenerator } from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeAll, describe, expect, test, vi } from "vitest"

// Same stubs as public-spec-operations.test.ts: the router is only inspected.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

type SpecOperation = {
  operationId?: string
  security?: unknown
  requestBody?: { content: Record<string, { schema: unknown }> }
  responses: Record<string, unknown>
  "x-mcp"?: { visibility?: string; hitlPolicy?: string }
}
type Spec = {
  paths: Record<string, Record<string, SpecOperation>>
}

const LEGAL_PAGES_PATH = "/v1/white-label/legal-pages"
let spec: Spec
let withChannelApiTokenSecurity: typeof import("@/lib/orpc/public-spec").withChannelApiTokenSecurity

beforeAll(async () => {
  const { publicRouter } = await import("@/routers/public")
  const publicSpec = await import("@/lib/orpc/public-spec")
  withChannelApiTokenSecurity = publicSpec.withChannelApiTokenSecurity
  const generated = await new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  }).generate(
    publicRouter,
    publicSpec.publicSpecGenerateOptions("white-label-legal-pages-spec.test"),
  )
  spec = publicSpec.withMcpHitlPolicy(
    withChannelApiTokenSecurity(generated),
  ) as unknown as Spec
}, 120_000)

const operationAt = (path: string, method: string): SpecOperation => {
  const operation = spec.paths[path]?.[method]
  if (!operation) {
    throw new Error(`${method} ${path} is not in the spec`)
  }
  return operation
}

describe("white-label legal pages in the public spec", () => {
  test("the prefix marks its own paths only, not look-alikes", () => {
    const operation = (): SpecOperation => ({ responses: {} })
    const marked = withChannelApiTokenSecurity({
      paths: {
        "/v1/white-label": { get: operation() },
        "/v1/white-label/anything": { get: operation() },
        "/v1/white-labels": { get: operation() },
        "/v1/white-label-extra/legal-pages": { get: operation() },
        "/v1/contacts/white-label": { get: operation() },
      },
    } as never) as unknown as Spec
    const secured = Object.entries(marked.paths)
      .filter(([, methods]) => methods.get?.security)
      .map(([path]) => path)
    expect(secured.sort()).toEqual([
      "/v1/white-label",
      "/v1/white-label/anything",
    ])
  })

  test("update documents 403, 409 and 422 for the caller", () => {
    const responses = operationAt(LEGAL_PAGES_PATH, "patch").responses
    expect(Object.keys(responses)).toEqual(
      expect.arrayContaining(["403", "409", "422"]),
    )
    expect(JSON.stringify(responses["422"])).toContain("missingFields")
    expect(JSON.stringify(responses["422"])).toContain("legalPagesIncomplete")
    expect(JSON.stringify(responses["409"])).toContain(
      "legalPagesDomainRequired",
    )
    expect(JSON.stringify(responses["403"])).toContain("legalPagesNotAvailable")
    expect(
      JSON.stringify(
        operationAt(`${LEGAL_PAGES_PATH}/preview`, "post").responses["403"],
      ),
    ).toContain("legalPagesNotAvailable")
  })

  // The CLI sends `--field null` as JSON null for exactly this shape
  // (`acceptsNull` in apps/cli/src/dynamic-executor.ts, pinned by its tests).
  test("every detail is a string-or-null union, so a CLI or agent can clear it", () => {
    const body = JSON.stringify(
      operationAt(LEGAL_PAGES_PATH, "patch").requestBody?.content[
        "application/json"
      ]?.schema,
    )
    const parsed = JSON.parse(body) as {
      properties: Record<string, unknown>
      required?: string[]
    }
    for (const field of [
      "legalName",
      "registeredAddress",
      "countryCode",
      "registrationNumber",
      "contactEmail",
    ]) {
      expect(parsed.properties[field]).toMatchObject({
        anyOf: expect.arrayContaining([{ type: "null" }]),
      })
    }
    // Nothing is required: omitted means unchanged.
    expect(parsed.required ?? []).toEqual([])
  })

  test("none of them is in the default MCP tool set", () => {
    for (const [path, method] of [
      [LEGAL_PAGES_PATH, "get"],
      [LEGAL_PAGES_PATH, "patch"],
      [`${LEGAL_PAGES_PATH}/preview`, "post"],
    ] as const) {
      expect(operationAt(path, method)["x-mcp"]?.visibility).not.toBe("default")
    }
  })

  test("the preview needs no confirmation, the update does", () => {
    expect(
      operationAt(`${LEGAL_PAGES_PATH}/preview`, "post")["x-mcp"]?.hitlPolicy,
    ).toBe("none")
    expect(
      operationAt(LEGAL_PAGES_PATH, "patch")["x-mcp"]?.hitlPolicy,
    ).not.toBe("none")
  })
})
