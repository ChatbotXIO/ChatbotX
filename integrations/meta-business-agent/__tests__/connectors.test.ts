import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  createConnector,
  createConnectorTool,
  deleteConnector,
  deleteConnectorTool,
  getConnector,
  getConnectorLogs,
  getConnectorTool,
  listConnectors,
  listConnectorTools,
  refreshConnectorMcpTools,
  runConnectorTool,
  updateConnector,
  updateConnectorTool,
  upsertConnectorApiKey,
  upsertConnectorCertificate,
  upsertConnectorOAuth,
} from "../src/apis/connectors"
import { MetaBusinessAgentException } from "../src/exception"
import { parseToolRunOutput, toolRunSchema } from "../src/schemas"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()
const CONNECTOR = "agent_connectors/c1"

describe("connectors", () => {
  test("listConnectors before onboarding fails with notOnboarded", async () => {
    server.use(
      http.get(entityUrl("agent_connectors"), () =>
        HttpResponse.json(fixture("error-not-onboarded"), { status: 400 }),
      ),
    )
    await expect(listConnectors(credentials)).rejects.toMatchObject({
      code: "notOnboarded",
    })
  })

  test("createConnector posts an API_KEY connector and parses the masked secret", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl("agent_connectors"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("connector-api-key"), { status: 201 })
      }),
    )
    const input = {
      name: "cbx_probe_key",
      description: "d",
      base_url: "https://httpbin.org",
      auth_type: "API_KEY" as const,
      auth_config: {
        api_key: {
          headers: [
            { field_name: "Authorization", value: "secret", prefix: "Bearer " },
          ],
        },
      },
    }
    const connector = await createConnector(credentials, input)
    expect(body).toEqual(input)
    expect(connector.auth_config?.api_key?.headers?.[0]?.value).toBe("********")
  })

  test("a duplicate connector name fails with alreadyExists", async () => {
    server.use(
      http.post(entityUrl("agent_connectors"), () =>
        HttpResponse.json(fixture("error-connector-exists"), { status: 409 }),
      ),
    )
    await expect(
      createConnector(credentials, {
        name: "cbx_probe_key",
        description: "d",
        base_url: "https://httpbin.org",
        auth_type: "NONE",
      }),
    ).rejects.toMatchObject({ code: "alreadyExists" })
  })

  test("getConnector, list and delete", async () => {
    server.use(
      http.get(entityUrl(CONNECTOR), () =>
        HttpResponse.json(fixture("connector-none")),
      ),
      http.get(entityUrl("agent_connectors"), () => HttpResponse.json([])),
      http.delete(
        entityUrl(CONNECTOR),
        () => new HttpResponse(null, { status: 204 }),
      ),
    )
    expect((await getConnector(credentials, "c1")).auth_type).toBe("NONE")
    expect(await listConnectors(credentials)).toEqual([])
    await expect(deleteConnector(credentials, "c1")).resolves.toBeUndefined()
  })

  test("upsertConnectorApiKey wraps the config as api_key_config", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertApiKey`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("connector-api-key"))
      }),
    )
    const config = {
      headers: [
        { field_name: "Authorization", value: "k2", prefix: "Bearer " },
      ],
    }
    await upsertConnectorApiKey(credentials, "c1", config)
    expect(body).toEqual({ api_key_config: config })
  })

  test("upsertApiKey on a NONE connector is an invalid request", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertApiKey`), () =>
        HttpResponse.json(fixture("error-invalid-api-key-config"), {
          status: 400,
        }),
      ),
    )
    await expect(
      upsertConnectorApiKey(credentials, "c1", {}),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })

  test("a failed upsertApiKey never exposes the request body (the store token) to a serializer", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertApiKey`), () =>
        HttpResponse.json(fixture("error-invalid-api-key-config"), {
          status: 400,
        }),
      ),
    )
    const secret = "cbx_agt_secret-token-value"

    const failure = await upsertConnectorApiKey(credentials, "c1", {
      headers: [{ field_name: "Authorization", value: secret }],
    }).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(MetaBusinessAgentException)
    const exception = failure as MetaBusinessAgentException
    expect(JSON.stringify(exception)).not.toContain(secret)
    expect(
      JSON.stringify(Object.fromEntries(Object.entries(exception))),
    ).not.toContain(secret)
    // The ky error carries the request body, so it must not be kept at all.
    expect(exception.cause).toBeUndefined()
    expect(String(exception.stack)).not.toContain(secret)
  })
})

describe("connector tools", () => {
  test("createConnectorTool posts the request definition; list parses it", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/tools`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("connector-tool"), { status: 201 })
      }),
      http.get(entityUrl(`${CONNECTOR}/tools`), () =>
        HttpResponse.json([fixture("connector-tool")]),
      ),
    )
    const input = {
      name: "search_products",
      description: "Search products by keyword",
      user_auth_required: false,
      request_definition: {
        method: "GET" as const,
        path: "/get",
        query_parameters: {
          q: { type: "string" as const, description: "k", required: true },
        },
      },
    }
    const tool = await createConnectorTool(credentials, "c1", input)
    expect(body).toEqual(input)
    expect(tool.request_definition.query_parameters?.q?.required).toBe(true)
    expect(await listConnectorTools(credentials, "c1")).toHaveLength(1)
  })

  test("createConnectorTool accepts a path parameter definition (reference shape)", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/tools`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(
          {
            id: "<id>",
            name: "get_product",
            description: "d",
            user_auth_required: false,
            request_definition: (body as { request_definition: unknown })
              .request_definition,
          },
          { status: 201 },
        )
      }),
    )
    const tool = await createConnectorTool(credentials, "c1", {
      name: "get_product",
      description: "d",
      user_auth_required: false,
      request_definition: {
        method: "GET",
        path: "/api/products/{productId}",
        path_parameters: { productId: { type: "string", description: "id" } },
      },
    })
    expect(tool.request_definition.path_parameters?.productId?.type).toBe(
      "string",
    )
  })

  test("runConnectorTool sends input as a JSON-encoded string", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/tools/t1/run`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("tool-run"))
      }),
    )
    const run = await runConnectorTool(credentials, "c1", "t1", {
      q: "running shoes",
    })
    expect(body).toEqual({ input: '{"q":"running shoes"}' })
    expect(run.status).toBe("success")
    expect(JSON.parse(run.output)).toHaveProperty("body")
  })

  test("runConnectorTool defaults to an empty input object", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/tools/t1/run`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("tool-run"))
      }),
    )
    await runConnectorTool(credentials, "c1", "t1")
    expect(body).toEqual({ input: "{}" })
  })
})

describe("ids placed in a path", () => {
  test.each([
    "",
    ".",
    "..",
  ])("%j is refused before any HTTP call", async (id) => {
    await expect(getConnector(credentials, id)).rejects.toMatchObject({
      code: "invalidRequest",
    })
    await expect(deleteConnector(credentials, id)).rejects.toMatchObject({
      code: "invalidRequest",
    })
    await expect(listConnectorTools(credentials, id)).rejects.toMatchObject({
      code: "invalidRequest",
    })
    await expect(runConnectorTool(credentials, "1", id)).rejects.toMatchObject({
      code: "invalidRequest",
    })
    await expect(runConnectorTool(credentials, id, "1")).rejects.toMatchObject({
      code: "invalidRequest",
    })
  })
})

describe("connector update and credentials", () => {
  test("updateConnector PUTs the whole connector", async () => {
    let body: unknown
    let method = ""
    server.use(
      http.put(entityUrl(CONNECTOR), async ({ request }) => {
        method = request.method
        body = await request.json()
        return HttpResponse.json(fixture("connector-none"))
      }),
    )
    const input = {
      name: "cbx_probe",
      description: "d",
      base_url: "https://httpbin.org",
      auth_type: "NONE" as const,
    }
    await updateConnector(credentials, "c1", input)
    expect(method).toBe("PUT")
    expect(body).toEqual(input)
  })

  test("an invalid connector request is one generic invalidRequest", async () => {
    server.use(
      http.post(entityUrl("agent_connectors"), () =>
        HttpResponse.json(fixture("error-connector-invalid"), { status: 400 }),
      ),
    )
    await expect(
      createConnector(credentials, {
        name: "bad__name",
        description: "d",
        base_url: "https://httpbin.org",
        auth_type: "NONE",
      }),
    ).rejects.toMatchObject({ code: "invalidRequest", outcomeUnknown: false })
  })

  test("upsertApiKey replaces the set and the masked value is read back", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertApiKey`), () =>
        HttpResponse.json(fixture("connector-api-key-query")),
      ),
    )
    const connector = await upsertConnectorApiKey(credentials, "c1", {
      query_params: [{ field_name: "key", value: "v" }],
    })
    expect(connector.auth_config?.api_key?.headers).toEqual([])
    expect(connector.auth_config?.api_key?.query_params?.[0]?.value).toBe(
      "********",
    )
  })

  test("upsertConnectorOAuth wraps the credentials as oauth_config; the response carries no auth_config", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertOAuth`), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("connector-oauth"))
      }),
    )
    const oauth = {
      token_url: "https://auth.example.com/token",
      scopes_to_request: ["read"],
      client_id: "id",
      client_secret: "oauth-client-secret-value",
    }
    const connector = await upsertConnectorOAuth(credentials, "c1", oauth)
    expect(body).toEqual({ oauth_config: oauth })
    expect(connector.auth_config).toBeNull()
    expect(connector.connection_status.status).toBe("ACTIVE")
  })

  test("upsertConnectorCertificate posts the PEMs and reads the metadata without a key", async () => {
    let body: unknown
    server.use(
      http.post(
        entityUrl(`${CONNECTOR}/upsertCertificate`),
        async ({ request }) => {
          body = await request.json()
          return HttpResponse.json({
            ...(fixture("connector-none") as object),
            mtls_config: {
              has_certificate: true,
              fingerprint: "<fingerprint>",
              expires_at: 1,
              subject: "CN=<subject>",
              client_certificate: "<pem>",
            },
          })
        },
      ),
    )
    const certificate = {
      client_certificate: "-----BEGIN CERTIFICATE-----\nx",
      client_key: "-----BEGIN PRIVATE KEY-----\nx",
    }
    const connector = await upsertConnectorCertificate(
      credentials,
      "c1",
      certificate,
    )
    expect(body).toEqual(certificate)
    expect(connector.mtls_config).toMatchObject({ has_certificate: true })
    expect(connector.mtls_config).not.toHaveProperty("client_key")
  })

  test("a bad certificate is invalidRequest and never echoes the key", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/upsertCertificate`), () =>
        HttpResponse.json(fixture("error-certificate-invalid"), {
          status: 400,
        }),
      ),
    )
    const key = "-----BEGIN PRIVATE KEY-----\nsecret-key-material"
    const failure = await upsertConnectorCertificate(credentials, "c1", {
      client_certificate: "-----BEGIN CERTIFICATE-----\nx",
      client_key: key,
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MetaBusinessAgentException)
    const exception = failure as MetaBusinessAgentException
    expect(exception.code).toBe("invalidRequest")
    expect(exception.cause).toBeUndefined()
    expect(JSON.stringify(exception)).not.toContain("secret-key-material")
    expect(String(exception.stack)).not.toContain("secret-key-material")
  })

  test("refreshConnectorMcpTools POSTs without a body and reads mcp_tool_sync", async () => {
    let method = ""
    let text = "unset"
    server.use(
      http.post(
        entityUrl(`${CONNECTOR}/refreshMCPTools`),
        async ({ request }) => {
          method = request.method
          text = await request.text()
          return HttpResponse.json(fixture("connector-mcp"))
        },
      ),
    )
    const connector = await refreshConnectorMcpTools(credentials, "c1")
    expect(method).toBe("POST")
    expect(text).toBe("")
    expect(connector.mcp_tool_sync).toMatchObject({
      status: "READY",
      tool_count: 3,
    })
  })

  test("an MCP refresh that failed is a 200 with ERROR", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/refreshMCPTools`), () =>
        HttpResponse.json({
          ...(fixture("connector-mcp") as object),
          mcp_tool_sync: { status: "ERROR", last_attempted_at: 1 },
        }),
      ),
    )
    const connector = await refreshConnectorMcpTools(credentials, "c1")
    expect(connector.mcp_tool_sync?.status).toBe("ERROR")
  })
})

describe("connector logs", () => {
  test("sends the range, filters and flags as query parameters", async () => {
    let url: URL | undefined
    server.use(
      http.get(entityUrl(`${CONNECTOR}/logs`), ({ request }) => {
        url = new URL(request.url)
        return HttpResponse.json(fixture("connector-logs-stats"))
      }),
    )
    const logs = await getConnectorLogs(credentials, "c1", {
      start_time: 100,
      end_time: 200,
      limit: 50,
      tool_id: "t1",
      include_stats: true,
      summary_only: true,
      top_n: 5,
    })
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      start_time: "100",
      end_time: "200",
      limit: "50",
      tool_id: "t1",
      include_stats: "true",
      summary_only: "true",
      top_n: "5",
    })
    expect(logs.data).toEqual([])
    expect(logs.stats).toMatchObject({
      start_count: 0,
      time_window_seconds: 86_400,
    })
  })

  test("without a query nothing is sent; a range over 7 days is invalidRequest", async () => {
    let search = "unset"
    server.use(
      http.get(entityUrl(`${CONNECTOR}/logs`), ({ request }) => {
        search = new URL(request.url).search
        return HttpResponse.json(fixture("error-logs-range"), { status: 400 })
      }),
    )
    await expect(getConnectorLogs(credentials, "c1")).rejects.toMatchObject({
      code: "invalidRequest",
    })
    expect(search).toBe("")
  })

  test("parses individual events and failure patterns", async () => {
    server.use(
      http.get(entityUrl(`${CONNECTOR}/logs`), () =>
        HttpResponse.json({
          data: [
            {
              event_time: "2026-05-13T21:46:58Z",
              failure_code_name: "TRANSPORT_ERROR",
              error_message: "m",
              tool_name: "t",
            },
            { occurrences: 3, last_seen: "2026-05-13T21:46:58Z" },
          ],
        }),
      ),
    )
    const logs = await getConnectorLogs(credentials, "c1")
    expect(logs.data).toHaveLength(2)
    expect(logs.stats).toBeUndefined()
  })
})

describe("connector tool get, update and delete", () => {
  const TOOL = `${CONNECTOR}/tools/t1`

  test("getConnectorTool parses nested bodies and both binding kinds", async () => {
    server.use(
      http.get(entityUrl(TOOL), () =>
        HttpResponse.json(fixture("tool-nested")),
      ),
    )
    const tool = await getConnectorTool(credentials, "c1", "t1")
    const definition = tool.request_definition
    expect(definition.query_parameters?.lang?.binding).toEqual({
      kind: "default",
      value: "en",
    })
    expect(definition.headers?.["X-Customer"]?.binding).toEqual({
      kind: "macro",
      macro: "WHATSAPP_PHONE_NUMBER",
    })
    expect(definition.body?.params.items?.type).toBe("array")
    expect(typeof definition.body?.params.items?.items).toBe("string")
    expect(definition.body?.required).toEqual(["note"])
  })

  test("updateConnectorTool PUTs the required fields again and keeps the optional ones", async () => {
    let body: unknown
    let method = ""
    server.use(
      http.put(entityUrl(TOOL), async ({ request }) => {
        method = request.method
        body = await request.json()
        return HttpResponse.json(fixture("tool-nested"))
      }),
    )
    const input = {
      name: "echo_order",
      description: "Echo order v2",
      user_auth_required: false,
      request_definition: { method: "GET" as const, path: "/get" },
      transformation_spec: {
        version: 1,
        steps: [{ kind: "truncate", target: ".a", params: '{"field":"a"}' }],
      },
    }
    await updateConnectorTool(credentials, "c1", "t1", input)
    expect(method).toBe("PUT")
    expect(body).toEqual(input)
  })

  test("an MCP connector lists its discovered tools as bodiless POST definitions", async () => {
    server.use(
      http.get(entityUrl("agent_connectors/m1/tools"), () =>
        HttpResponse.json(fixture("connector-mcp-tools")),
      ),
    )
    const tools = await listConnectorTools(credentials, "m1")
    expect(tools).toHaveLength(3)
    expect(tools[0]?.request_definition).toEqual({ method: "POST", path: "" })
  })

  test("a bodiless tool parses without optional fields", async () => {
    server.use(
      http.get(entityUrl(TOOL), () =>
        HttpResponse.json(fixture("tool-status-500")),
      ),
    )
    const tool = await getConnectorTool(credentials, "c1", "t1")
    expect(tool.transformation_spec).toBeUndefined()
    expect(tool.user_auth_action_config).toBeUndefined()
  })

  test("an update with a binding on an object node, or a missing path parameter, is invalidRequest", async () => {
    for (const name of ["error-tool-binding", "error-tool-path-parameter"]) {
      server.use(
        http.put(entityUrl(TOOL), () =>
          HttpResponse.json(fixture(name), { status: 400 }),
        ),
      )
      await expect(
        updateConnectorTool(credentials, "c1", "t1", {
          name: "n",
          description: "d",
          user_auth_required: false,
          request_definition: { method: "GET", path: "/x" },
        }),
      ).rejects.toMatchObject({ code: "invalidRequest", outcomeUnknown: false })
    }
  })

  test("a transformation_spec Meta cannot parse is invalidRequest", async () => {
    server.use(
      http.post(entityUrl(`${CONNECTOR}/tools`), () =>
        HttpResponse.json(fixture("error-tool-transformation"), {
          status: 400,
        }),
      ),
    )
    await expect(
      createConnectorTool(credentials, "c1", {
        name: "n",
        description: "d",
        user_auth_required: false,
        request_definition: { method: "GET", path: "/x" },
        transformation_spec: { version: 1, steps: [{ kind: "truncate" }] },
      }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })

  test("deleteConnectorTool reads a 204; a second delete is notFound", async () => {
    server.use(
      http.delete(
        entityUrl(TOOL),
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.delete(entityUrl(`${CONNECTOR}/tools/gone`), () =>
        HttpResponse.json(fixture("error-tool-not-found"), { status: 404 }),
      ),
    )
    await expect(
      deleteConnectorTool(credentials, "c1", "t1"),
    ).resolves.toBeUndefined()
    await expect(
      deleteConnectorTool(credentials, "c1", "gone"),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("a tool id that climbs the path is refused before any call", async () => {
    await expect(
      getConnectorTool(credentials, "c1", ".."),
    ).rejects.toMatchObject({ code: "invalidRequest" })
    await expect(
      updateConnectorTool(credentials, "..", "t1", {
        name: "n",
        description: "d",
        user_auth_required: false,
        request_definition: { method: "GET", path: "/x" },
      }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
    await expect(
      deleteConnectorTool(credentials, "c1", ""),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })
})

describe("parseToolRunOutput", () => {
  const run = (output: string) => ({ status: "success" as const, output })

  test("code 1 carries the upstream HTTP status and data", () => {
    expect(
      parseToolRunOutput(toolRunSchema.parse(fixture("tool-run"))),
    ).toEqual({
      code: 1,
      message: null,
      failureCode: null,
      upstreamHttpStatus: 200,
      upstreamData: {
        args: { q: "running shoes" },
        url: "https://httpbin.org/get?q=running+shoes",
      },
    })
  })

  test("code 1 with an upstream 404 is a result, not an envelope error", () => {
    const body = JSON.stringify({
      output: { status: 404, data: { error: "no such order" } },
    })
    expect(
      parseToolRunOutput(run(JSON.stringify({ status: { code: 1 }, body }))),
    ).toMatchObject({ code: 1, upstreamHttpStatus: 404 })
  })

  test("code 2 is an external service error with no upstream body", () => {
    expect(
      parseToolRunOutput(
        toolRunSchema.parse(fixture("tool-run-external-error")),
      ),
    ).toEqual({
      code: 2,
      message: "External service error",
      failureCode: 33,
      upstreamHttpStatus: null,
      upstreamData: undefined,
    })
  })

  test.each([
    ["not JSON", "oops"],
    ["no status", JSON.stringify({ body: "" })],
    ["no body", JSON.stringify({ status: { code: 1 } })],
  ])("%s is not the documented envelope (null, so the caller says unknown)", (_label, output) => {
    expect(parseToolRunOutput(run(output))).toBeNull()
  })

  test("a code-1 body that is not the upstream envelope keeps the code and no status", () => {
    expect(
      parseToolRunOutput(
        run(JSON.stringify({ status: { code: 1 }, body: "not json" })),
      ),
    ).toMatchObject({ code: 1, upstreamHttpStatus: null })
  })
})
