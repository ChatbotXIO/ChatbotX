import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  createConnector,
  createConnectorTool,
  deleteConnector,
  getConnector,
  listConnectors,
  listConnectorTools,
  runConnectorTool,
  upsertConnectorApiKey,
} from "../src/apis/connectors"
import { MetaBusinessAgentException } from "../src/exception"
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
