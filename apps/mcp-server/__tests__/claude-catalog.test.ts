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
    "/v1/widgets/charge": {
      post: op("widgets.charge", { hitlPolicy: "none", readOnlyHint: false }),
    },
    "/v1/contacts": { get: op("contacts.list", { visibility: "default" }) },
    "/v1/connections": { post: op("connections.create", READ_ONLY) },
  },
}

// Routes only the confirmation preview tests need.
const gated = (operationId: string) =>
  op(operationId, { hitlPolicy: "confirm_diff" }, idParam)
const previewPaths = {
  // The connect flow as the builder serves it: the GET, cancel, target
  // selection and reconnect are all excluded from the profile.
  "/v1/connect-sessions/{id}": {
    get: op("connectSessions.get", {}, idParam),
    delete: op("connectSessions.cancel", {}, idParam),
  },
  "/v1/connect-sessions/{id}/targets": {
    post: gated("connectSessions.connectTargets"),
  },
  "/v1/connections/{id}/reconnect": {
    post: op("connections.reconnect", {}, idParam),
  },
  // Served writes whose closest GET is the excluded connect session GET.
  "/v1/connect-sessions/{id}/notes": {
    post: gated("connectSessions.annotate"),
    delete: op("connectSessions.clearNotes", {}, idParam),
  },
  "/v1/vaults/{id}": {
    get: op("vaults.get", { visibility: "hidden" }, idParam),
    delete: op("vaults.remove", {}, idParam),
  },
  "/v1/vaults/{id}/lock": { post: gated("vaults.lock") },
  "/v1/jobs/{id}": { get: op("jobs.get", { readOnlyHint: false }, idParam) },
  "/v1/jobs/{id}/stop": { post: gated("jobs.stop") },
  "/v1/flows/{id}": {
    get: op("flows.get", {}, idParam),
    patch: gated("flows.updateDraft"),
  },
  "/v1/bins/{id}": {
    get: op("bins.get", { deleteOperation: true }, idParam),
  },
  "/v1/bins/{id}/seal": { post: gated("bins.seal") },
  "/v1/logs/{id}": { get: op("logs.get", { destructiveHint: true }, idParam) },
  "/v1/logs/{id}/seal": { post: gated("logs.seal") },
  "/v1/flows/{id}/publish": {
    get: op("flows.secret", { visibility: "hidden" }, idParam),
    post: gated("flows.publish"),
  },
  "/v1/broadcasts/{id}": {
    get: op("connectionProviders.list", {}, idParam),
  },
  "/v1/broadcasts/{id}/stop": { post: gated("broadcasts.stop") },
  "/v1/sequences/{id}": {
    get: op("sequences.peek", {}, idParam),
    patch: gated("sequences.update"),
  },
}
let extraPaths: object = {}

const BRAND = /chatbotx/i
// Wording of the removed workspace delete setting.
const DELETE_SETTING_WORDING = /admin|turned off/i
const originalFetch = globalThis.fetch
let apiCalls: string[] = []
let token: object = { permission: "full", scopes: null }
/** Per "METHOD /path" API response overrides. */
let apiResponses: Record<string, { status: number; body: object }> = {}

beforeEach(() => {
  vi.resetModules()
  apiCalls = []
  apiResponses = {}
  extraPaths = {}
  token = { permission: "full", scopes: null }
  globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/public-spec.json")) {
      return Promise.resolve(
        Response.json({ ...spec, paths: { ...spec.paths, ...extraPaths } }),
      )
    }
    if (url.endsWith("/v1/token")) {
      return Promise.resolve(Response.json({ workspaceId: "w1", ...token }))
    }
    const call = `${init?.method} ${new URL(url).pathname}`
    apiCalls.push(call)
    const override = apiResponses[call]
    return Promise.resolve(
      override
        ? Response.json(override.body, { status: override.status })
        : Response.json({ ok: true }),
    )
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
  const write = (name: unknown, args?: unknown) =>
    call("api_write", { name, arguments: args })
  const remove = (name: unknown, args?: unknown) =>
    call("api_delete", { name, arguments: args })
  return { list, call, read, write, remove }
}

const text = (result: Result) => result.content[0]?.text ?? ""
const names = (result: Result): string[] =>
  JSON.parse(text(result)).matches.map((match: Tool) => match.name)

describe("catalog flag", () => {
  test("the default level is write", async () => {
    const { list } = await connect()
    const listed = (await list()).map((tool) => tool.name)
    expect(listed).toEqual(
      expect.arrayContaining([
        "api_search",
        "api_describe",
        "api_read",
        "api_write",
        "api_delete",
      ]),
    )
  })

  test("off serves no api_* tool", async () => {
    const { list, call } = await connect("off")
    const listed = (await list()).map((tool) => tool.name)
    expect(listed).toEqual(["contacts_list", "get_guide"])
    const result = await call("api_read", { name: "widgets_list" })
    expect(text(result)).toBe("Unknown tool: api_read")
    expect(apiCalls).toEqual([])
  })

  test("read adds exactly the three read-only tools", async () => {
    const { list } = await connect("read")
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

  test("read does not handle api_write or api_delete", async () => {
    const { call } = await connect("read")
    for (const name of ["api_write", "api_delete"]) {
      const result = await call(name, {
        name: "widgets_create",
        arguments: { _confirm: true },
      })
      expect(text(result)).toBe(`Unknown tool: ${name}`)
    }
    expect(apiCalls).toEqual([])
  })

  test("write adds api_write and api_delete as destructive tools", async () => {
    const { list } = await connect("write")
    const catalog = (await list()).filter((t) => t.name.startsWith("api_"))
    expect(catalog.map((tool) => tool.name)).toEqual([
      "api_search",
      "api_describe",
      "api_read",
      "api_write",
      "api_delete",
    ])
    for (const tool of catalog.slice(3)) {
      expect(tool.annotations).toMatchObject({
        title: expect.any(String),
        readOnlyHint: false,
        destructiveHint: true,
      })
    }
    expect(JSON.stringify(catalog)).not.toMatch(BRAND)
    expect(JSON.stringify(catalog)).not.toMatch(DELETE_SETTING_WORDING)
  })

  test.each([
    [{ permission: "read_only", scopes: null }, ["api_delete"]],
    [
      { permission: "full", scopes: null, canDelete: true },
      ["api_write", "api_delete"],
    ],
    [{ permission: "full", scopes: null, canDelete: false }, ["api_write"]],
    [{ permission: "read_only", scopes: null, canDelete: false }, []],
  ])("write lists for token %j: %j", async (introspected, expected) => {
    token = introspected
    const { list } = await connect("write")
    const destructive = (await list())
      .map((tool) => tool.name)
      .filter((name) => name === "api_write" || name === "api_delete")
    expect(destructive).toEqual(expected)
  })
})

describe("api_write", () => {
  test.each([
    ["widgets_list", "read", "api_read"],
    ["widgets_get", "read", "api_read"],
    ["widgets_remove", "delete", "api_delete"],
    ["widgets_purge", "delete", "api_delete"],
    ["widgets_wipe", "delete", "api_delete"],
    ["widgets_stale", "delete", "api_delete"],
    ["widgets_old", "delete", "api_delete"],
  ])("refuses %s (a %s) and names %s", async (name, kind, tool) => {
    const { write } = await connect("write")
    const result = await write(name, { id: "7", _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(`a ${kind} operation`)
    expect(text(result)).toContain(tool)
    expect(apiCalls).toEqual([])
  })

  test("a gated write asks for confirmation, then runs with _confirm", async () => {
    const { write } = await connect("write")
    const pending = await write("widgets_create", { name: "a" })
    expect(pending.isError).toBeUndefined()
    expect(JSON.parse(text(pending))).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      proposed: { name: "a" },
      tool: "widgets_create",
    })
    expect(apiCalls).toEqual([])

    const done = await write("widgets_create", { name: "a", _confirm: true })
    expect(done.isError).toBeUndefined()
    expect(apiCalls).toEqual(["POST /v1/widgets"])
  })

  test.each([
    false,
    "true",
  ])("_confirm %j does not confirm", async (confirm) => {
    const { write, remove } = await connect("write")
    for (const result of [
      await write("widgets_create", { name: "a", _confirm: confirm }),
      await remove("widgets_purge", { _confirm: confirm }),
    ]) {
      expect(JSON.parse(text(result)).code).toBe("CONFIRMATION_REQUIRED")
    }
    expect(apiCalls).toEqual([])
  })

  test("every write asks first, even a route that opts out of confirmation", async () => {
    const { write } = await connect("write")
    for (const name of [
      "widgets_charge",
      "widgets_export",
      "widgets_dump",
      "widgets_sync",
    ]) {
      const result = await write(name, {})
      expect(result.isError, name).toBeUndefined()
      expect(JSON.parse(text(result)).code, name).toBe("CONFIRMATION_REQUIRED")
    }
    expect(apiCalls).toEqual([])

    expect((await write("widgets_charge", { _confirm: true })).isError).toBe(
      undefined,
    )
    expect(apiCalls).toEqual(["POST /v1/widgets/charge"])
  })

  test("runs a side-effect read-only route and a destructive one", async () => {
    const { write } = await connect("write")
    for (const name of ["widgets_export", "widgets_dump", "widgets_sync"]) {
      expect((await write(name, { _confirm: true })).isError, name).toBe(
        undefined,
      )
    }
    expect(apiCalls).toEqual([
      "POST /v1/widgets/export",
      "POST /v1/widgets/dump",
      "GET /v1/widgets/sync",
    ])
  })

  test("arguments must be an object", async () => {
    const { write } = await connect("write")
    expect((await write("widgets_create", ["x"])).isError).toBe(true)
    expect(apiCalls).toEqual([])
  })

  test("a read-only token cannot reach a write", async () => {
    token = { permission: "read_only", scopes: null }
    const { write } = await connect("write")
    const result = await write("widgets_create", { _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("Unknown operation: widgets_create")
    expect(apiCalls).toEqual([])
  })
})

describe("api_delete", () => {
  test.each([
    ["widgets_create", "write", "api_write"],
    ["widgets_export", "write", "api_write"],
    ["widgets_list", "read", "api_read"],
  ])("refuses %s (a %s) and names %s", async (name, kind, tool) => {
    const { remove } = await connect("write")
    const result = await remove(name, { id: "7", _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(`a ${kind} operation`)
    expect(text(result)).toContain(tool)
    expect(apiCalls).toEqual([])
  })

  test("a delete asks for confirmation, then runs with _confirm", async () => {
    const { remove } = await connect("write")
    const pending = await remove("widgets_remove", { id: "7" })
    expect(pending.isError).toBeUndefined()
    expect(JSON.parse(text(pending)).code).toBe("CONFIRMATION_REQUIRED")
    // The current state is read before asking; nothing is deleted.
    expect(apiCalls).toEqual(["GET /v1/widgets/7"])

    apiCalls = []
    await remove("widgets_remove", { id: "7", _confirm: true })
    await remove("widgets_purge", { _confirm: true })
    expect(apiCalls).toEqual(["DELETE /v1/widgets/7", "POST /v1/widgets/purge"])
  })

  test("a POST delete asks for confirmation first", async () => {
    const { remove } = await connect("write")
    for (const name of ["widgets_purge", "widgets_wipe"]) {
      const result = await remove(name, {})
      expect(result.isError, name).toBeUndefined()
      expect(JSON.parse(text(result)).code, name).toBe("CONFIRMATION_REQUIRED")
    }
    expect(apiCalls).toEqual([])
  })

  test.each([
    "sync",
    "secret",
  ])("an id that makes the confirmation read GET /v1/widgets/%s is refused", async (id) => {
    const { remove } = await connect("write")
    const result = await remove("widgets_remove", { id })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("names another operation")
    expect(apiCalls).toEqual([])
  })

  test("refused before confirmation when the token cannot delete", async () => {
    token = { permission: "full", scopes: null, canDelete: false }
    const { remove } = await connect("write")
    const result = await remove("widgets_remove", { id: "7" })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("This connection cannot delete data.")
    expect(apiCalls).toEqual([])
  })

  test("a read-only token cannot reach a delete", async () => {
    token = { permission: "read_only", scopes: null }
    const { remove } = await connect("write")
    const result = await remove("widgets_remove", { id: "7", _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("Unknown operation: widgets_remove")
    expect(apiCalls).toEqual([])
  })

  test("a path naming another route is refused", async () => {
    const { remove } = await connect("write")
    // DELETE /v1/widgets/stale is its own route.
    const result = await remove("widgets_remove", {
      id: "stale",
      _confirm: true,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("names another operation")
    expect(apiCalls).toEqual([])
  })

  test("a 403 from the API reaches the caller unchanged", async () => {
    const body = { code: "FORBIDDEN", message: "Not allowed." }
    apiResponses["DELETE /v1/widgets/7"] = { status: 403, body }
    // An older builder does not say whether the token can delete.
    const { remove } = await connect("write")
    const result = await remove("widgets_remove", { id: "7", _confirm: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe(`Error 403:\n${JSON.stringify(body, null, 2)}`)
    expect(apiCalls).toEqual(["DELETE /v1/widgets/7"])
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

  test("never find or run the channel-connect operations", async () => {
    extraPaths = previewPaths
    const { call, read, write, remove } = await connect("write")
    const found = names(
      await call("api_search", { query: "connections connect sessions" }),
    )
    expect(found).toContain("connect_sessions_annotate")
    const excluded = [
      "connections_reconnect",
      "connect_sessions_get",
      "connect_sessions_connect_targets",
      "connect_sessions_cancel",
    ]
    for (const name of excluded) {
      expect(found).not.toContain(name)
      expect((await call("api_describe", { name })).isError, name).toBe(true)
      for (const run of [read, write, remove]) {
        const result = await run(name, { id: "7", _confirm: true })
        expect(result.isError, name).toBe(true)
      }
    }
    expect(apiCalls).toEqual([])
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

describe("confirmation preview", () => {
  beforeEach(() => {
    extraPaths = previewPaths
  })

  const preview = (result: Result) => {
    const body = JSON.parse(text(result))
    expect(body.code).toBe("CONFIRMATION_REQUIRED")
    return body
  }

  test.each([
    ["an excluded parent", "api_write", "connect_sessions_annotate"],
    ["an excluded parent", "api_delete", "connect_sessions_clear_notes"],
    ["a hidden", "api_write", "vaults_lock"],
    ["a hidden", "api_delete", "vaults_remove"],
    ["a non-read", "api_write", "jobs_stop"],
    ["a delete", "api_write", "bins_seal"],
    ["a destructive", "api_write", "logs_seal"],
  ])("never reads %s GET (%s %s)", async (_why, tool, name) => {
    const { call } = await connect("write")
    const result = await call(tool, { name, arguments: { id: "7" } })
    expect(preview(result).currentStateUnavailable).toBe("no read operation")
    expect(apiCalls).toEqual([])
  })

  test.each([
    ["api_write", "connect_sessions_connect_targets"],
    ["api_write", "connections_reconnect"],
    ["api_delete", "connect_sessions_cancel"],
  ])("an excluded write is refused before any preview (%s %s)", async (tool, name) => {
    const { call } = await connect("write")
    for (const confirm of [false, true]) {
      const result = await call(tool, {
        name,
        arguments: { id: "7", _confirm: confirm },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).not.toContain("CONFIRMATION_REQUIRED")
    }
    expect(apiCalls).toEqual([])
  })

  test("a refused GET is not replaced by the parent's GET", async () => {
    const { call } = await connect("write")
    const result = await call("flows_publish", { id: "7" })
    expect(preview(result).currentStateUnavailable).toBe("no read operation")
    expect(apiCalls).toEqual([])
  })

  test("a named tool's own GET must be a read too", async () => {
    extraPaths = {
      ...previewPaths,
      "/v1/flows/{id}": {
        get: op("flows.get", { destructiveHint: true }, idParam),
        patch: gated("flows.updateDraft"),
      },
    }
    const { call } = await connect("write")
    preview(await call("flows_update_draft", { id: "7" }))
    expect(apiCalls).toEqual([])
  })

  test("a named tool never reads an excluded GET", async () => {
    const { call } = await connect("write")
    const result = await call("broadcasts_stop", { id: "7" })
    expect(preview(result).currentStateUnavailable).toBe("no read operation")
    expect(apiCalls).toEqual([])
  })

  test.each([
    ["read", ["GET /v1/sequences/7"]],
    ["off", []],
  ] as const)("catalog %s: a named tool previews through a non-named GET: %j", async (level, calls) => {
    const { call } = await connect(level)
    preview(await call("sequences_update", { id: "7" }))
    expect(apiCalls).toEqual(calls)
  })

  test("catalog off still previews through a named GET", async () => {
    const { call } = await connect("off")
    preview(await call("flows_update_draft", { id: "7" }))
    expect(apiCalls).toEqual(["GET /v1/flows/7"])
  })
})

describe("named tools", () => {
  beforeEach(() => {
    extraPaths = {
      ...previewPaths,
      "/v1/flows/drafts": { get: op("flows.drafts", READ_ONLY) },
      "/v1/flows/archive": {
        patch: op("flows.archive", { hitlPolicy: "confirm_diff" }),
      },
    }
  })

  test("an id naming another route is refused and nothing runs", async () => {
    const { call } = await connect("write")
    const read = await call("flows_get", { id: "drafts" })
    expect(read.isError).toBe(true)
    expect(text(read)).toBe(
      "Invalid path parameter: it names another operation.",
    )
    const write = await call("flows_update_draft", {
      id: "archive",
      _confirm: true,
    })
    expect(write.isError).toBe(true)
    expect(text(write)).toContain("names another operation")
    expect(apiCalls).toEqual([])

    await call("flows_get", { id: "7" })
    expect(apiCalls).toEqual(["GET /v1/flows/7"])
  })

  test.each([
    false,
    true,
  ])("a write whose confirmation read names another route is refused (_confirm: %s)", async (confirm) => {
    const { call } = await connect("write")
    const result = await call("flows_publish", {
      id: "drafts",
      ...(confirm ? { _confirm: true } : {}),
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("names another operation")
    expect(apiCalls).toEqual([])

    await call("flows_publish", { id: "7", _confirm: true })
    expect(apiCalls).toEqual(["POST /v1/flows/7/publish"])
  })

  test("a call that does not ask first is not refused for its confirmation read", async () => {
    extraPaths = {
      ...extraPaths,
      "/v1/flows/{id}/publish": {
        post: op(
          "flows.publish",
          { hitlPolicy: "none", readOnlyHint: false },
          idParam,
        ),
      },
    }
    const { call } = await connect("write")
    const result = await call("flows_publish", { id: "drafts" })
    expect(result.isError).toBeFalsy()
    expect(apiCalls).toEqual(["POST /v1/flows/drafts/publish"])
  })

  test("a GET with its own confirmation step is never read for a preview", async () => {
    extraPaths = {
      ...previewPaths,
      "/v1/sequences/{id}": {
        get: op(
          "sequences.peek",
          { readOnlyHint: true, hitlPolicy: "confirm_diff" },
          idParam,
        ),
        patch: gated("sequences.update"),
      },
    }
    const { call } = await connect("write")
    const body = JSON.parse(text(await call("sequences_update", { id: "7" })))
    expect(body.code).toBe("CONFIRMATION_REQUIRED")
    expect(body.currentStateUnavailable).toBe("no read operation")
    expect(apiCalls).toEqual([])
  })
})
