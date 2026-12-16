import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from "vitest"
import {
  type DynamicTool,
  isWorkspaceTokenOperation,
  toSnakeCase,
} from "../src/openapi-loader"

describe("toSnakeCase", () => {
  test.each([
    ["tags.list", "tags_list"],
    ["aiAgents.list", "ai_agents_list"],
    ["contacts.listTags", "contacts_list_tags"],
    ["botFields.bulkUpdate", "bot_fields_bulk_update"],
    ["workspaceMembers.get", "workspace_members_get"],
    ["externalWebhooks.delete", "external_webhooks_delete"],
    ["contacts.addTagsByName", "contacts_add_tags_by_name"],
  ])("%s -> %s", (input, expected) => {
    expect(toSnakeCase(input)).toBe(expected)
  })

  // Documented gap: a run of acronym-like segments (e.g. an `MCPServers`
  // resource) does not split the way a human would expect. Not exercised by
  // any current operationId — revisit if one is ever added.
  test.todo("aiMCPServers -> ai_mcpservers")
})

describe("isWorkspaceTokenOperation", () => {
  test("undefined security means the document-level workspace-token default applies", () => {
    expect(isWorkspaceTokenOperation({})).toBe(true)
  })

  test("a workspace-token scheme in the security array is true", () => {
    expect(
      isWorkspaceTokenOperation({
        security: [{ bearerAuth: [] }],
      }),
    ).toBe(true)
  })

  test("a channel-token-only scheme is false", () => {
    expect(
      isWorkspaceTokenOperation({
        security: [{ channelApiToken: [] }],
      }),
    ).toBe(false)
  })

  test("an empty security array (no auth) is false", () => {
    expect(isWorkspaceTokenOperation({ security: [] })).toBe(false)
  })
})

describe("loadOpenApiSpec", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("skips deprecated and non-workspace-token operations", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/tags": {
            get: { operationId: "tags.list", summary: "List tags" },
          },
          "/v1/channels/api/messages": {
            post: {
              operationId: "channels.sendMessage",
              summary: "Send message",
              security: [{ channelApiToken: [] }],
            },
          },
          "/v1/legacy-things": {
            get: {
              operationId: "legacyThings.list",
              summary: "List legacy things",
              deprecated: true,
            },
          },
        },
      }),
    }) as unknown as typeof fetch

    // `loadOpenApiSpec` caches its result in a module-level variable, so a
    // fresh module instance (via `vi.resetModules()` in `beforeEach`) is
    // required per test — otherwise this test would read the previous
    // test's cached tools instead of parsing its own fetch mock.
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const tools = await loadOpenApiSpec()

    expect(tools.map((tool) => tool.name)).toEqual(["tags_list"])
  })

  test("a snake_case name collision keeps only the first operation in the returned list, getCachedTools, AND getToolByName — never advertising a tool tools/call can't reach", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/ai-mcp-servers": {
            get: { operationId: "aiMCPServers.list", summary: "First" },
          },
          "/v1/ai-mcpservers": {
            get: { operationId: "aiMcpservers.list", summary: "Second" },
          },
        },
      }),
    }) as unknown as typeof fetch

    const { loadOpenApiSpec, getCachedTools, getToolByName } = await import(
      "../src/openapi-loader"
    )
    const tools = await loadOpenApiSpec()

    // Both operationIds snake_case to "ai_mcpservers_list" — only the first
    // survives, and it must survive identically everywhere a caller can
    // read the tool list from.
    expect(
      tools.filter((tool) => tool.name === "ai_mcpservers_list"),
    ).toHaveLength(1)
    expect(
      getCachedTools().filter((tool) => tool.name === "ai_mcpservers_list"),
    ).toHaveLength(1)
    expect(getToolByName("ai_mcpservers_list")?.description).toBe("First")
  })

  test("joins summary and description into one tool description", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/contacts": {
            get: {
              operationId: "contacts.list",
              summary: "List contacts",
              description: "Supports keyword search and filters.",
            },
          },
          "/v1/tags": {
            get: { operationId: "tags.list", summary: "List tags" },
          },
        },
      }),
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const tools = await loadOpenApiSpec()

    expect(
      tools.find((tool) => tool.name === "contacts_list")?.description,
    ).toBe("List contacts\n\nSupports keyword search and filters.")
    // No `description` on the operation — falls back to `summary` alone,
    // not "summary\n\nundefined".
    expect(tools.find((tool) => tool.name === "tags_list")?.description).toBe(
      "List tags",
    )
  })

  test("adds a scope requirement to a GET tool description", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/tags": {
            get: {
              operationId: "tags.list",
              summary: "List tags",
              "x-mcp": { scope: "contacts" },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.description).toBe(
      "List tags\n\nRequires token scope: contacts.",
    )
  })

  test("adds scope and full-token requirements to a POST tool description", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/tags": {
            post: {
              operationId: "tags.create",
              summary: "Create tag",
              "x-mcp": { scope: "contacts" },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.description).toBe(
      "Create tag\n\nRequires token scope: contacts.\nRequires a full (non read-only) token.",
    )
  })

  test("adds the full-token requirement when readOnlyHint is explicitly false", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/tags": {
            post: {
              operationId: "tags.create",
              summary: "Create tag",
              "x-mcp": { readOnlyHint: false, scope: "contacts" },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.description).toBe(
      "Create tag\n\nRequires token scope: contacts.\nRequires a full (non read-only) token.",
    )
  })

  test("a field the shapes of a body describe differently takes any of them", async () => {
    const schema = {
      oneOf: [
        {
          properties: {
            kind: { const: "image" },
            postText: { type: "string" },
          },
          required: ["kind", "postText"],
        },
        {
          properties: {
            kind: { const: "aiVideo" },
            prompt: { type: "string" },
          },
          required: ["kind", "prompt"],
        },
      ],
    }
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/posts/ai/media": {
            post: {
              operationId: "socialPostsAi.createMedia",
              requestBody: { content: { "application/json": { schema } } },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.inputSchema.properties.kind).toEqual({
      anyOf: [{ const: "image" }, { const: "aiVideo" }],
    })
    expect(tool?.inputSchema.required).toEqual(["kind"])
  })

  test("merges allOf request body properties and requirements", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/messages": {
            post: {
              operationId: "messages.create",
              requestBody: {
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        {
                          properties: { content: { type: "string" } },
                          required: ["content"],
                          type: "object",
                        },
                        {
                          properties: { contactId: { type: "string" } },
                          required: ["contactId"],
                          type: "object",
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.bodyParamNames).toEqual(["content", "contactId"])
    expect(tool?.inputSchema).toEqual({
      properties: {
        _confirm: {
          description:
            "Set to true only after the user has reviewed the proposed action and explicitly confirmed it.",
          type: "boolean",
        },
        contactId: { type: "string" },
        content: { type: "string" },
      },
      required: ["content", "contactId"],
      type: "object",
    })
  })

  test("merges oneOf request body properties without marking branch fields required", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({
        paths: {
          "/v1/messages": {
            post: {
              operationId: "messages.create",
              requestBody: {
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        {
                          properties: { text: { type: "string" } },
                          required: ["text"],
                          type: "object",
                        },
                        {
                          properties: { templateId: { type: "string" } },
                          required: ["templateId"],
                          type: "object",
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      }),
      ok: true,
    }) as unknown as typeof fetch

    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.bodyParamNames).toEqual(["text", "templateId"])
    expect(tool?.inputSchema).toEqual({
      properties: {
        _confirm: {
          description:
            "Set to true only after the user has reviewed the proposed action and explicitly confirmed it.",
          type: "boolean",
        },
        templateId: { type: "string" },
        text: { type: "string" },
      },
      type: "object",
    })
  })
})

describe("refreshOpenApiSpecIfStale", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
  })

  const specResponse = (toolName: string, etag: string) => ({
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === "ETag" ? etag : null) },
    json: async () => ({
      servers: [{ url: "https://api.example.com" }],
      paths: {
        [`/v1/${toolName}`]: {
          get: { operationId: `${toolName}.list`, summary: "List" },
        },
      },
    }),
  })

  test("within the TTL, returns the cached tools without fetching again", async () => {
    const fetchMock = vi.fn().mockResolvedValue(specResponse("tags", '"v1"'))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const { loadOpenApiSpec, refreshOpenApiSpecIfStale } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1000) // well under the default 300_000ms TTL
    const tools = await refreshOpenApiSpecIfStale()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(tools.map((t) => t.name)).toEqual(["tags_list"])
  })

  test("past the TTL, re-fetches with If-None-Match and adopts the new tool list on a 200", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(specResponse("tags", '"v1"'))
      .mockResolvedValueOnce(specResponse("contacts", '"v2"'))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const { loadOpenApiSpec, refreshOpenApiSpecIfStale } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    vi.advanceTimersByTime(300_001)
    const tools = await refreshOpenApiSpecIfStale()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      headers: expect.objectContaining({ "If-None-Match": '"v1"' }),
    })
    expect(tools.map((t) => t.name)).toEqual(["contacts_list"])
  })

  test("past the TTL, a 304 keeps the previous tool list and resets the TTL window", async () => {
    const notModified = {
      ok: false,
      status: 304,
      headers: { get: () => null },
      json: async () => ({}),
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(specResponse("tags", '"v1"'))
      .mockResolvedValueOnce(notModified)
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const { loadOpenApiSpec, refreshOpenApiSpecIfStale } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    vi.advanceTimersByTime(300_001)
    const tools = await refreshOpenApiSpecIfStale()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(tools.map((t) => t.name)).toEqual(["tags_list"])

    // The window reset on the 304, so an immediately following call must not
    // trigger yet another fetch.
    const toolsAgain = await refreshOpenApiSpecIfStale()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(toolsAgain.map((t) => t.name)).toEqual(["tags_list"])
  })

  test("a failed background refresh keeps serving the previous tool list", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(specResponse("tags", '"v1"'))
      .mockRejectedValueOnce(new Error("network down"))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const { loadOpenApiSpec, refreshOpenApiSpecIfStale } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    vi.advanceTimersByTime(300_001)
    const tools = await refreshOpenApiSpecIfStale()

    expect(tools.map((t) => t.name)).toEqual(["tags_list"])
  })

  test("concurrent stale refreshes share one in-flight fetch", async () => {
    let resolveFetch: (value: unknown) => void = () => undefined
    const pendingResponse = new Promise((resolve) => {
      resolveFetch = resolve
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(specResponse("tags", '"v1"'))
      .mockReturnValueOnce(pendingResponse)
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const { loadOpenApiSpec, refreshOpenApiSpecIfStale } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    vi.advanceTimersByTime(300_001)
    const call1 = refreshOpenApiSpecIfStale()
    const call2 = refreshOpenApiSpecIfStale()

    resolveFetch(specResponse("contacts", '"v2"'))
    const [result1, result2] = await Promise.all([call1, call2])

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result1).toBe(result2)
  })
})

describe("x-mcp visibility, scope, and annotations", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  const specWithOperation = (
    operation: Record<string, unknown>,
    method = "get",
  ) => ({
    ok: true,
    headers: { get: () => null },
    json: async () => ({
      servers: [{ url: "https://api.example.com" }],
      paths: {
        "/v1/tags": { [method]: { operationId: "tags.list", ...operation } },
      },
    }),
  })

  test("an operation with no x-mcp is hidden", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithOperation({})) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()
    expect(tool?.visibility).toBe("hidden")
  })

  test("x-mcp.visibility: 'default' makes the tool visible; scope is carried through", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      specWithOperation({
        "x-mcp": { visibility: "default", scope: "contacts" },
      }),
    ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()
    expect(tool?.visibility).toBe("default")
    expect(tool?.scope).toBe("contacts")
  })

  test("points public Teams tools to their operational guide", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      specWithOperation({
        tags: ["Teams"],
      }),
    ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.description).toContain(
      'get_guide with name "inbox-and-handover"',
    )
  })

  test("annotations use the summary title and GET defaults", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        specWithOperation({ summary: "List tags" }),
      ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()
    expect(tool?.annotations).toEqual({
      title: "List tags",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
  })

  test("annotations fall back to the operation ID when summary is absent", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithOperation({})) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.annotations.title).toBe("tags.list")
  })

  test("a POST operation without hints defaults to destructive, not read-only", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        specWithOperation({ summary: "Create tag" }, "post"),
      ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.annotations.readOnlyHint).toBe(false)
    expect(tool?.annotations.destructiveHint).toBe(true)
  })

  test("a POST operation defaults to a closed world", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        specWithOperation({ summary: "Create tag" }, "post"),
      ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.annotations.openWorldHint).toBe(false)
  })

  test("a confirm_outbound operation is open world", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      specWithOperation({
        summary: "Send message",
        "x-mcp": { hitlPolicy: "confirm_outbound" },
      }),
    ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.annotations.openWorldHint).toBe(true)
  })

  test("an x-mcp openWorldHint overrides the outbound policy", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      specWithOperation({
        summary: "Send message",
        "x-mcp": {
          hitlPolicy: "confirm_outbound",
          openWorldHint: false,
        },
      }),
    ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.annotations.openWorldHint).toBe(false)
  })

  test("x-mcp annotation hints override the method-inferred defaults", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      specWithOperation({
        "x-mcp": { visibility: "default", destructiveHint: true },
      }),
    ) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()
    expect(tool?.annotations.destructiveHint).toBe(true)
    expect(tool?.annotations.title).toBe("tags.list")
    // readOnlyHint/idempotentHint still fall back to the GET-method default.
    expect(tool?.annotations.readOnlyHint).toBe(true)
  })

  test("a DELETE operation defaults to destructive and idempotent, not read-only", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: { "/v1/tags/{id}": { delete: { operationId: "tags.delete" } } },
      }),
    }) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()
    expect(tool?.annotations).toEqual({
      title: "tags.delete",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    })
  })

  test("uses an explicit readOnlyHint as a legacy no-confirm fallback", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/flows/validate": {
            post: {
              operationId: "flows.validate",
              "x-mcp": { readOnlyHint: true },
            },
          },
        },
      }),
    }) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const [tool] = await loadOpenApiSpec()

    expect(tool?.hitlPolicy).toBe("none")
    expect(tool?.inputSchema.properties).not.toHaveProperty("_confirm")
  })

  test("defaults an unannotated POST to confirmation and leaves GET unmodified", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/tags": { get: { operationId: "tags.list" } },
          "/v1/tags/{id}": { post: { operationId: "tags.update" } },
        },
      }),
    }) as unknown as typeof fetch
    const { loadOpenApiSpec } = await import("../src/openapi-loader")
    const tools = await loadOpenApiSpec()
    const getTool = tools.find((tool) => tool.name === "tags_list")
    const postTool = tools.find((tool) => tool.name === "tags_update")

    expect(getTool?.hitlPolicy).toBe("none")
    expect(getTool?.inputSchema.properties).not.toHaveProperty("_confirm")
    expect(postTool?.hitlPolicy).toBe("confirm_diff")
    expect(postTool?.inputSchema.properties).toHaveProperty("_confirm")
  })

  test("keeps the loader policy union aligned with the generated spec", () => {
    expectTypeOf<DynamicTool["hitlPolicy"]>().toEqualTypeOf<
      "none" | "confirm_diff" | "confirm_destructive" | "confirm_outbound"
    >()
  })
})

describe("getVisibleTools", () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("returns only visibility: 'default' tools, independent of getCachedTools", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/tags": {
            get: {
              operationId: "tags.list",
              summary: "List tags",
              "x-mcp": { visibility: "default" },
            },
          },
          "/v1/minigames": {
            get: { operationId: "minigames.list", summary: "List minigames" },
          },
        },
      }),
    }) as unknown as typeof fetch

    const { loadOpenApiSpec, getCachedTools, getVisibleTools } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(
      getCachedTools()
        .map((t) => t.name)
        .sort(),
    ).toEqual(["minigames_list", "tags_list"])
    expect(getVisibleTools().map((t) => t.name)).toEqual(["tags_list"])
  })

  test("looks up hidden tools without exposing Object prototype properties", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/minigames": {
            get: { operationId: "minigames.list", summary: "List minigames" },
          },
        },
      }),
    }) as unknown as typeof fetch

    const { getToolByName, loadOpenApiSpec } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(getToolByName("minigames_list")?.visibility).toBe("hidden")
    expect(getToolByName("unknown_tool")).toBeUndefined()
    expect(getToolByName("toString")).toBeUndefined()
    expect(getToolByName("constructor")).toBeUndefined()
  })

  const specWithScopedTools = () => ({
    ok: true,
    headers: { get: () => null },
    json: async () => ({
      servers: [{ url: "https://api.example.com" }],
      paths: {
        "/v1/tags": {
          get: {
            operationId: "tags.list",
            summary: "List tags",
            "x-mcp": { visibility: "default", scope: "contacts" },
          },
        },
        "/v1/flows": {
          get: {
            operationId: "flows.list",
            summary: "List flows",
            "x-mcp": { visibility: "default", scope: "automation" },
          },
        },
        "/v1/reports/query": {
          post: {
            operationId: "reports.query",
            summary: "Query reports",
            "x-mcp": {
              visibility: "default",
              scope: "contacts",
              readOnlyHint: true,
            },
          },
        },
        "/v1/tags/{id}": {
          delete: {
            operationId: "tags.delete",
            summary: "Delete a tag",
            "x-mcp": { visibility: "default", scope: "contacts" },
          },
        },
        "/v1/capabilities": {
          get: {
            operationId: "capabilities.get",
            summary: "Discover capabilities",
            "x-mcp": {
              visibility: "default",
              scope: "contacts",
              alwaysVisible: true,
            },
          },
        },
      },
    }),
  })

  test("introspection: null (fetch failed) fails open — no scope filtering", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithScopedTools()) as unknown as typeof fetch
    const { loadOpenApiSpec, getVisibleTools } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(
      getVisibleTools(null)
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      "capabilities_get",
      "flows_list",
      "reports_query",
      "tags_delete",
      "tags_list",
    ])
  })

  test("scopes: null means unrestricted — every default tool stays visible", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithScopedTools()) as unknown as typeof fetch
    const { loadOpenApiSpec, getVisibleTools } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(
      getVisibleTools({ permission: "full", scopes: null, workspaceId: "ws-1" })
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      "capabilities_get",
      "flows_list",
      "reports_query",
      "tags_delete",
      "tags_list",
    ])
  })

  test("a scoped token only sees tools whose scope it holds, plus alwaysVisible tools", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithScopedTools()) as unknown as typeof fetch
    const { loadOpenApiSpec, getVisibleTools } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(
      getVisibleTools({
        permission: "full",
        scopes: ["automation"],
        workspaceId: "ws-1",
      })
        .map((t) => t.name)
        .sort(),
    ).toEqual(["capabilities_get", "flows_list"])
  })

  test("a read_only token only sees GET tools plus readOnlyHint POST tools", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(specWithScopedTools()) as unknown as typeof fetch
    const { loadOpenApiSpec, getVisibleTools } = await import(
      "../src/openapi-loader"
    )
    await loadOpenApiSpec()

    expect(
      getVisibleTools({
        permission: "read_only",
        scopes: ["contacts", "automation"],
        workspaceId: "ws-1",
      })
        .map((t) => t.name)
        .sort(),
    ).toEqual(["capabilities_get", "flows_list", "reports_query", "tags_list"])
  })
})
