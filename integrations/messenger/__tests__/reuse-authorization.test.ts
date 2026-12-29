import { afterEach, describe, expect, test, vi } from "vitest"
import { integration } from "../src/integration"
import { MESSENGER_REUSE_REQUIRED_SCOPES } from "../src/scopes"

const reuse = integration.connection?.reuseAuthorization
if (!reuse) {
  throw new Error("Messenger must declare reuseAuthorization")
}

const credential = {
  clientId: "app-1",
  clientSecret: "secret-1",
  version: "v23.0",
  stateParams: { workspaceId: "ws-1" },
}

const FAR_FUTURE = Math.floor(Date.now() / 1000) + 3600
const debugData = (override: Record<string, unknown> = {}) => ({
  data: {
    is_valid: true,
    app_id: "app-1",
    type: "USER",
    scopes: [...MESSENGER_REUSE_REQUIRED_SCOPES],
    expires_at: FAR_FUTURE,
    data_access_expires_at: FAR_FUTURE,
    ...override,
  },
})

const check = () => reuse.checkAccessToken({ accessToken: "token", credential })

const stubFetch = (status: number, body: unknown = {}) => {
  const fetchMock = vi.fn(
    async (_request: Request) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

// The decision table is tested once, in `@chatbotx.io/sdk`; this runs the real
// http client (ky, with its retry policy) against a stubbed `fetch`, so it
// covers what this integration wires into it: one reuse check is one request.
describe("Messenger reuseAuthorization wiring", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("inspects the token with this app's credentials against the integration's own scopes", async () => {
    const fetchMock = stubFetch(200, debugData())

    await expect(check()).resolves.toBe("reusable")

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const request = fetchMock.mock.calls[0]?.[0]
    const url = new URL(request?.url ?? "")
    expect(url.pathname).toBe("/v23.0/debug_token")
    expect(url.searchParams.get("input_token")).toBe("token")
    expect(request?.headers.get("Authorization")).toBe("Bearer app-1|secret-1")
    expect(reuse.signInProviderId).toBe("facebook")
  })

  test("a token missing a required scope is invalid", async () => {
    stubFetch(200, debugData({ scopes: ["pages_show_list"] }))

    await expect(check()).resolves.toBe("invalid")
  })

  test.each([
    ["a Graph rate limit", 4, "unavailable"],
    ["a Graph rejection", 190, "invalid"],
  ])("reads %s (code %i) as %s, in one request", async (_name, code, expected) => {
    const fetchMock = stubFetch(400, { error: { code, message: "graph" } })

    await expect(check()).resolves.toBe(expected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test.each([
    408, 429, 503,
  ])("a %i reply is one request, not a retried burst", async (status) => {
    const fetchMock = stubFetch(status)

    await expect(check()).resolves.toBe("unavailable")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("a Graph call that hangs is unavailable after the short reuse timeout, not the client's 30s", async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (request: Request) =>
            new Promise<Response>((_resolve, reject) => {
              request.signal.addEventListener("abort", () =>
                reject(request.signal.reason),
              )
            }),
        ),
      )
      const result = check()

      await vi.advanceTimersByTimeAsync(5000)

      await expect(result).resolves.toBe("unavailable")
    } finally {
      vi.useRealTimers()
    }
  })

  test("a response whose body never finishes is unavailable after the short reuse timeout", async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        "fetch",
        // Like a real fetch, aborting the request errors its body stream.
        vi.fn(
          async (request: Request) =>
            new Response(
              new ReadableStream({
                start: (controller) =>
                  request.signal.addEventListener("abort", () =>
                    controller.error(request.signal.reason),
                  ),
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
        ),
      )
      const result = check()

      await vi.advanceTimersByTimeAsync(5000)

      await expect(result).resolves.toBe("unavailable")
    } finally {
      vi.useRealTimers()
    }
  })

  test("builds the user-level auth the picker lists accounts from", () => {
    expect(
      reuse.buildAuth({
        accessToken: "token",
        credential,
        callbackUrl: "https://app.example/cb",
      }),
    ).toEqual({
      authType: "oauth2",
      clientId: "app-1",
      clientSecret: "secret-1",
      redirectUrl: "https://app.example/cb",
      version: "v23.0",
      tokens: { accessToken: "token" },
    })
  })
})
