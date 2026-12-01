import { delay, HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import { z } from "zod"
import { MetaBusinessAgentException } from "../src/exception"
import { metaBusinessAgentClient } from "../src/lib/http-client"
import {
  ACCESS_TOKEN,
  ENTITY_ID,
  entityUrl,
  fixture,
  useMswServer,
} from "./support/server"

const server = useMswServer()
const base = { entityId: ENTITY_ID, accessToken: ACCESS_TOKEN } as const
const okSchema = z.object({ ok: z.boolean() })

const capture = async (promise: Promise<unknown>) =>
  promise.catch((error: unknown) => error)

describe("metaBusinessAgentClient", () => {
  test("sends the bearer token and the API version", async () => {
    let headers: Headers | undefined
    server.use(
      http.get(entityUrl("ping"), ({ request }) => {
        headers = request.headers
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "get",
      path: "ping",
    })
    expect(headers?.get("authorization")).toBe(`Bearer ${ACCESS_TOKEN}`)
    expect(headers?.get("x-api-version")).toBe("2.0.0")
  })

  test("encodes the entity id so it cannot add path segments", async () => {
    let pathname = ""
    server.use(
      http.get("https://api.facebook.com/*", ({ request }) => {
        pathname = new URL(request.url).pathname
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      entityId: "1/../2",
      method: "get",
      path: "ping",
    })
    expect(pathname).toBe("/1%2F..%2F2/ping")
  })

  test("a 204 resolves to undefined", async () => {
    server.use(
      http.delete(
        entityUrl("agent_config/faq/f1"),
        () => new HttpResponse(null, { status: 204 }),
      ),
    )
    await expect(
      metaBusinessAgentClient.request(z.undefined(), {
        ...base,
        method: "delete",
        path: "agent_config/faq/f1",
      }),
    ).resolves.toBeUndefined()
  })

  test("an HTTP error becomes a classified, definite failure", async () => {
    server.use(
      http.get(entityUrl("agent_config/settings"), () =>
        HttpResponse.json(fixture("error-terms-of-service"), { status: 403 }),
      ),
    )
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "agent_config/settings",
      }),
    )
    expect(error).toBeInstanceOf(MetaBusinessAgentException)
    expect(error).toMatchObject({
      code: "termsRequired",
      httpStatusCode: 403,
      outcomeUnknown: false,
    })
  })

  test("a 5xx is outcome-unknown", async () => {
    server.use(
      http.post(entityUrl("agent_config/faq"), () =>
        HttpResponse.json({ title: "x", detail: "y" }, { status: 503 }),
      ),
    )
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "post",
        path: "agent_config/faq",
        json: {},
      }),
    )
    expect(error).toMatchObject({ code: "unavailable", outcomeUnknown: true })
  })

  test("reads Retry-After and the error type from a 429 and a 400", async () => {
    server.use(
      http.get(entityUrl("limited"), () =>
        HttpResponse.json(
          { title: "Too many", detail: "slow down" },
          { status: 429, headers: { "Retry-After": "120" } },
        ),
      ),
      http.post(entityUrl("agent_config/faq"), () =>
        HttpResponse.json(
          { title: "Rejected", detail: "Policy", type: "contentRejected" },
          { status: 400 },
        ),
      ),
    )
    const limited = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "limited",
      }),
    )
    expect(limited).toMatchObject({
      code: "rateLimited",
      retryAfterSeconds: 120,
    })

    const rejected = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "post",
        path: "agent_config/faq",
        json: {},
      }),
    )
    expect(rejected).toMatchObject({
      code: "contentRejected",
      type: "contentRejected",
      outcomeUnknown: false,
    })
  })

  test("ignores a Retry-After that is not a whole number of seconds", async () => {
    server.use(
      http.get(entityUrl("limited"), () =>
        HttpResponse.json(
          { title: "t", detail: "d" },
          {
            status: 429,
            headers: { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" },
          },
        ),
      ),
    )
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "limited",
      }),
    )
    expect(error).toMatchObject({ retryAfterSeconds: undefined })
  })

  test("falls back to the X-FB-Request-ID header when the body has no trace id", async () => {
    server.use(
      http.get(
        entityUrl("bodyless"),
        () =>
          new HttpResponse(null, {
            status: 502,
            headers: { "X-FB-Request-ID": "req-header" },
          }),
      ),
      http.get(entityUrl("withbody"), () =>
        HttpResponse.json(
          { title: "t", detail: "d", fbtrace_id: "body-trace" },
          { status: 500, headers: { "X-FB-Request-ID": "req-header" } },
        ),
      ),
    )
    const bodyless = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "bodyless",
      }),
    )
    expect(bodyless).toMatchObject({ fbTraceId: "req-header" })
    const withBody = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "withbody",
      }),
    )
    expect(withBody).toMatchObject({ fbTraceId: "body-trace" })
  })

  test("a body that does not match the schema is outcome-unknown", async () => {
    server.use(
      http.post(entityUrl("agent_config/faq"), () =>
        HttpResponse.json({ unexpected: true }, { status: 201 }),
      ),
    )
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "post",
        path: "agent_config/faq",
        json: {},
      }),
    )
    expect(error).toMatchObject({
      code: "invalidResponse",
      outcomeUnknown: true,
    })
  })

  test("a call slower than the deadline is outcome-unknown", async () => {
    server.use(
      http.post(entityUrl("agent_config/faq"), async () => {
        await delay(2000)
        return HttpResponse.json({ ok: true })
      }),
    )
    const startedAt = Date.now()
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "post",
        path: "agent_config/faq",
        json: {},
        timeoutMs: 100,
      }),
    )
    expect(Date.now() - startedAt).toBeLessThan(1500)
    expect(error).toMatchObject({ code: "unavailable", outcomeUnknown: true })
  })

  test("a dropped connection is outcome-unknown", async () => {
    server.use(http.get(entityUrl("ping"), () => HttpResponse.error()))
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "ping",
      }),
    )
    expect(error).toMatchObject({ code: "unavailable", outcomeUnknown: true })
  })

  test("never retries a failed call", async () => {
    let calls = 0
    server.use(
      http.get(entityUrl("ping"), () => {
        calls += 1
        return HttpResponse.json({ title: "x", detail: "y" }, { status: 500 })
      }),
    )
    await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "ping",
      }),
    )
    expect(calls).toBe(1)
  })
})
