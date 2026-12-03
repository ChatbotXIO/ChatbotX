import { delay, HttpResponse, http } from "msw"
import { afterEach, describe, expect, test, vi } from "vitest"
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

describe("metaBusinessAgentClient non-JSON bodies and query", () => {
  test("sends a string body with its own content type and no JSON encoding", async () => {
    let received: { type: string | null; text: string } | undefined
    server.use(
      http.post(entityUrl("raw"), async ({ request }) => {
        received = {
          type: request.headers.get("content-type"),
          text: await request.text(),
        }
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "post",
      path: "raw",
      body: "a=1",
      headers: { "Content-Type": "text/plain" },
    })
    expect(received).toEqual({ type: "text/plain", text: "a=1" })
  })

  test("a caller header can never replace the Authorization header", async () => {
    let authorization: string | null = null
    server.use(
      http.post(entityUrl("raw"), ({ request }) => {
        authorization = request.headers.get("authorization")
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "post",
      path: "raw",
      body: "x",
      headers: { Authorization: "Bearer attacker" },
    })
    expect(authorization).toBe(`Bearer ${ACCESS_TOKEN}`)
  })

  test("sends a streamed body with duplex half", async () => {
    let text = ""
    server.use(
      http.post(entityUrl("stream"), async ({ request }) => {
        text = await request.text()
        return HttpResponse.json({ ok: true })
      }),
    )
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("ab"))
        controller.enqueue(new TextEncoder().encode("cd"))
        controller.close()
      },
    })
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "post",
      path: "stream",
      body: stream,
      duplex: "half",
    })
    expect(text).toBe("abcd")
  })

  test("leaves undefined query values out and encodes the rest", async () => {
    let search = ""
    server.use(
      http.get(entityUrl("q"), ({ request }) => {
        search = new URL(request.url).search
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "get",
      path: "q",
      searchParams: { a: "x y", b: undefined, c: 0, d: false },
    })
    expect(search).toBe("?a=x+y&c=0&d=false")
  })

  test("a JSON call is unchanged: JSON body and content type, no query", async () => {
    let received:
      | { type: string | null; body: unknown; search: string }
      | undefined
    server.use(
      http.post(entityUrl("json"), async ({ request }) => {
        received = {
          type: request.headers.get("content-type"),
          body: await request.json(),
          search: new URL(request.url).search,
        }
        return HttpResponse.json({ ok: true })
      }),
    )
    await metaBusinessAgentClient.request(okSchema, {
      ...base,
      method: "post",
      path: "json",
      json: { a: 1 },
    })
    expect(received).toEqual({
      type: "application/json",
      body: { a: 1 },
      search: "",
    })
  })
})

describe("metaBusinessAgentClient network failures", () => {
  afterEach(() => vi.restoreAllMocks())

  // undici's shape; ky wraps it in a NetworkError, which the client must see through.
  const failWith = (code: string) =>
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error(`connect ${code}`), { code }),
      }),
    )

  test.each([
    ["ECONNREFUSED", false],
    ["ENOTFOUND", false],
    ["EAI_AGAIN", false],
    ["ECONNRESET", true],
  ])("a %s failure is outcomeUnknown=%s", async (code, unknown) => {
    failWith(code)
    const error = await capture(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "post",
        path: "ping",
        json: {},
      }),
    )
    expect(error).toBeInstanceOf(MetaBusinessAgentException)
    expect(error).toMatchObject({
      code: "unavailable",
      outcomeUnknown: unknown,
    })
  })
})
