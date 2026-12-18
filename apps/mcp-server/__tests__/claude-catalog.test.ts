import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const READ_ONLY = { readOnlyHint: true, hitlPolicy: "none" }
const op = (operationId: string, meta: object = {}, extra: object = {}) => ({
  operationId,
  summary: `${operationId} widgets`,
  "x-mcp": meta,
  ...extra,
})
const idParam = {
  parameters: [
    { in: "path", name: "id", required: true, schema: { type: "string" } },
  ],
}

const spec = {
  servers: [{ url: "https://api.example.com" }],
  paths: {
    "/v1/widgets": {
      get: op("widgets.list", { scope: "widgets" }),
      post: op("widgets.create", { hitlPolicy: "confirm_diff" }),
    },
    "/v1/widgets/{id}": {
      get: op("widgets.get", {}, idParam),
      delete: op("widgets.remove", {}, idParam),
    },
    "/v1/widgets/sync": {
      get: op("widgets.sync", { readOnlyHint: false }),
    },
    "/v1/widgets/purge": {
      post: op("widgets.purge", { deleteOperation: true }),
    },
    "/v1/widgets/preview": { post: op("widgets.preview", READ_ONLY) },
    "/v1/widgets/export": {
      post: op("widgets.export", {
        readOnlyHint: true,
        hitlPolicy: "confirm_outbound",
      }),
    },
    "/v1/widgets/peek": {
      post: op("widgets.peek", {
        readOnlyHint: true,
        hitlPolicy: "confirm_diff",
      }),
    },
    "/v1/widgets/dump": {
      post: op("widgets.dump", { ...READ_ONLY, destructiveHint: true }),
    },
    "/v1/{kind}/export": {
      get: op("kinds.export", READ_ONLY, {
        parameters: [
          {
            in: "path",
            name: "kind",
            required: true,
            schema: { type: "string" },
          },
        ],
      }),
    },
    "/v1/widgets/stale": { delete: op("widgets.stale", READ_ONLY) },
    "/v1/widgets/old": {
      delete: op("widgets.old", { ...READ_ONLY, deleteOperation: false }),
    },
    "/v1/widgets/rebuild": {
      get: op("widgets.rebuild", { readOnlyHint: false }, { deprecated: true }),
    },
    "/v1/widgets/wipe": {
      post: op("widgets.wipe", { ...READ_ONLY, deleteOperation: true }),
    },
    "/v1/widgets/secret": {
      get: op("widgets.secret", { visibility: "hidden" }),
    },
    "/v1/contacts": { get: op("contacts.list", { visibility: "default" }) },
    "/v1/connections": { post: op("connections.create", READ_ONLY) },
  },
}

const BRAND = /chatbotx/i
const originalFetch = globalThis.fetch
let apiCalls: string[] = []
let token: object = { permission: "full", scopes: null }

beforeEach(() => {
  vi.resetModules()
  apiCalls = []
  token = { permission: "full", scopes: null }
  globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/public-spec.json")) {
      return Promise.resolve(Response.json(spec))
    }
    if (url.endsWith("/v1/token")) {
      return Promise.resolve(Response.json({ workspaceId: "w1", ...token }))
    }
    apiCalls.push(`${init?.method} ${new URL(url).pathname}`)
    return Promise.resolve(Response.json({ ok: true }))
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.unstubAllEnvs()
})

type Result = {
  isError?: boolean
  content: Array<{ text: string }>
}
type Tool = { name: string; annotations: { readOnlyHint: boolean } }

const connect = async (
  flag?: "off" | "read" | "write",
  credentials: { token: string } | null = { token: "t" },
) => {
  if (flag) {
    vi.stubEnv("CHATBOTX_MCP_CLAUDE_CATALOG", flag)
  }
  const { createMcpServer } = await import("../src/server/create-mcp-server")
  const server = createMcpServer({
    profile: "claude",
    getCredentials: () => credentials ?? undefined,
  })
  const handlers = Reflect.get(server.server, "_requestHandlers") as Map<
    string,
    (request: unknown, extra: unknown) => Promise<unknown>
  >
  const request = <T>(method: string, params: object = {}) =>
    handlers.get(method)?.({ method, params }, {}) as Promise<T>
  const list = async () =>
    (await request<{ tools: Tool[] }>("tools/list")).tools
  const call = (name: string, args: object) =>
    request<Result>("tools/call", { name, arguments: args })
  const read = (name: unknown, args?: unknown) =>
    call("api_read", { name, arguments: args })
  return { list, call, read }
}

const text = (result: Result) => result.content[0]?.text ?? ""
const names = (result: Result): string[] =>
  JSON.parse(text(result)).matches.map((match: Tool) => match.name)

describe("catalog flag", () => {
  test.each([
    undefined,
    "off",
  ] as const)("%s serves no api_* tool", async (flag) => {
    const { list, call } = await connect(flag)
    const listed = (await list()).map((tool) => tool.name)
    expect(listed).toEqual(["contacts_list", "get_guide"])
    const result = await call("api_read", { name: "widgets_list" })
    expect(text(result)).toBe("Unknown tool: api_read")
    expect(apiCalls).toEqual([])
  })

  test.each([
    "read",
    "write",
  ] as const)("%s adds exactly the three read-only tools", async (flag) => {
    const { list } = await connect(flag)
    const catalog = (await list()).filter((t) => t.name.startsWith("api_"))
    expect(catalog.map((tool) => tool.name)).toEqual([
      "api_search",
      "api_describe",
      "api_read",
    ])
    for (const tool of catalog) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      })
    }
    expect(JSON.stringify(catalog)).not.toMatch(BRAND)
  })
})

describe("api_search and api_describe", () => {
  test("never return hidden, excluded or named-profile operations", async () => {
    const { call } = await connect("read")
    const found = names(
      await call("api_search", { query: "widgets contacts connections" }),
    )
    expect(found).toContain("widgets_create")
    for (const name of [
      "widgets_secret",
      "contacts_list",
      "connections_create",
    ]) {
      expect(found).not.toContain(name)
      expect((await call("api_describe", { name })).isError).toBe(true)
    }
  })

  test("describe gives the schema, kind and tool of a write", async () => {
    const { call } = await connect("read")
    const described = JSON.parse(
      text(await call("api_describe", { name: "widgets_remove" })),
    )
    expect(described).toMatchObject({ kind: "delete", runWith: "api_delete" })
    expect(described.inputSchema.required).toEqual(["id"])
  })

  test("a read-only token sees no write", async () => {
    token = { permission: "read_only", scopes: null }
    const { call } = await connect("read")
    const found = names(await call("api_search", { query: "widgets" }))
    expect(found).toContain("widgets_list")
    expect(found).not.toContain("widgets_create")
  })

  test("operations outside the token scopes are not reachable", async () => {
    token = { permission: "full", scopes: ["other"] }
    const { call, read } = await connect("read")
    const found = await call("api_search", { query: "widgets" })
    expect(names(found)).toEqual([])
    expect((await read("widgets_list")).isError).toBe(true)
    expect(apiCalls).toEqual([])
  })
})

describe("api_read", () => {
  test("runs a GET and a read-only POST", async () => {
    const { read } = await connect("read")
    expect((await read("widgets_get", { id: "7" })).isError).toBeUndefined()
    expect((await read("widgets_preview")).isError).toBeUndefined()
    expect(apiCalls).toEqual(["GET /v1/widgets/7", "POST /v1/widgets/preview"])
  })

  test.each([
    ["widgets_create", "api_write"],
    ["widgets_sync", "api_write"],
    ["widgets_remove", "api_delete"],
    ["widgets_purge", "api_delete"],
    ["widgets_export", "api_write"],
    ["widgets_dump", "api_write"],
    ["widgets_stale", "api_delete"],
    ["widgets_old", "api_delete"],
    ["widgets_wipe", "api_delete"],
  ])("refuses %s and names %s", async (name, tool) => {
    const { read } = await connect("read")
    const result = await read(name, { id: "7", _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(tool)
    expect(apiCalls).toEqual([])
  })

  test.each([
    "__proto__",
    "constructor",
    "widgets.list",
    "widgetsList",
    "contacts_list",
  ])("refuses the name %s", async (name) => {
    const { read } = await connect("read")
    expect((await read(name)).isError).toBe(true)
    expect(apiCalls).toEqual([])
  })

  test("arguments cannot change the method or the route", async () => {
    const { read } = await connect("read")
    await read("widgets_get", {
      id: "7",
      method: "DELETE",
      pathTemplate: "/v1/widgets/purge",
    })
    expect(apiCalls).toEqual(["GET /v1/widgets/7"])

    apiCalls = []
    for (const id of ["..", " . ", "", "sync", "secret", "rebuild"]) {
      expect((await read("widgets_get", { id })).isError, id).toBe(true)
    }
    expect((await read("widgets_get", ["7"])).isError).toBe(true)
    expect(apiCalls).toEqual([])
    await read("widgets_get", { id: "../purge" })
    await read("widgets_get", { id: "50% off" })
    expect(apiCalls).toEqual([
      "GET /v1/widgets/..%2Fpurge",
      "GET /v1/widgets/50%25%20off",
    ])
  })

  test("a path that resolves to another route is refused", async () => {
    const { read } = await connect("read")
    expect((await read("kinds_export", { kind: "widgets" })).isError).toBe(true)
    expect(apiCalls).toEqual([])
    await read("kinds_export", { kind: "gadgets" })
    expect(apiCalls).toEqual(["GET /v1/gadgets/export"])
  })

  test("a read never looks up state through another route", async () => {
    const { read } = await connect("read")
    expect((await read("widgets_peek")).isError).toBeUndefined()
    expect(apiCalls).toEqual(["POST /v1/widgets/peek"])
  })

  test("without an OAuth credential nothing runs", async () => {
    const { call, read } = await connect("read", null)
    expect((await read("widgets_list")).isError).toBe(true)
    expect((await call("api_search", { query: "widgets" })).isError).toBe(true)
    expect(apiCalls).toEqual([])
  })
})
