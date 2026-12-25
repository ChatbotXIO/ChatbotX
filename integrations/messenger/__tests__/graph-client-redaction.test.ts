import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const logged = vi.hoisted(() => ({ calls: [] as unknown[][] }))

vi.mock("../src/lib/logger", () => {
  const record = (...args: unknown[]) => {
    logged.calls.push(args)
  }
  return {
    logger: { warn: record, error: record, info: record, debug: record },
  }
})

const { debugToken, getFacebookUser } = await import("../src/apis/auth")

const INPUT_TOKEN = "SENTINEL_INPUT_TOKEN_9f3a"
const ACCESS_TOKEN = "SENTINEL_ACCESS_TOKEN_77c1"
const APP_TOKEN = "123|SENTINEL_APP_SECRET_b2e8"

const graphError = (status: number) =>
  new Response(
    JSON.stringify({
      error: { code: 190, type: "OAuthException", message: "Invalid token" },
    }),
    { status, headers: { "content-type": "application/json" } },
  )

const textOf = (error: unknown): string =>
  error instanceof Error ? `${error.message}\n${error.stack}` : String(error)

/** Every log argument, the thrown error and the origin error it carries. */
const everythingObserved = (thrown: unknown): string =>
  JSON.stringify(logged.calls, (_key, value) =>
    value instanceof Error ? textOf(value) : value,
  ) +
  textOf(thrown) +
  textOf((thrown as { originError?: unknown } | undefined)?.originError)

describe("Graph client never writes tokens to logs or errors", () => {
  beforeEach(() => {
    logged.calls = []
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("a rejected debug_token call (input_token query + Authorization header)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(graphError(400)))

    const thrown = await debugToken({
      inputToken: INPUT_TOKEN,
      appAccessToken: APP_TOKEN,
    }).catch((error: unknown) => error)

    expect(thrown).toBeInstanceOf(Error)
    expect(logged.calls.length).toBeGreaterThan(0)
    const observed = everythingObserved(thrown)
    expect(observed).not.toContain(INPUT_TOKEN)
    expect(observed).not.toContain("SENTINEL_APP_SECRET")
  })

  test("a rejected call that carries access_token in the query", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(graphError(400)))

    const thrown = await getFacebookUser(ACCESS_TOKEN).catch(
      (error: unknown) => error,
    )

    expect(logged.calls.length).toBeGreaterThan(0)
    expect(everythingObserved(thrown)).not.toContain(ACCESS_TOKEN)
  })

  test("a network failure whose error text embeds the request URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValue(
          new TypeError(
            `fetch failed: https://graph.facebook.com/v23.0/me?access_token=${ACCESS_TOKEN}`,
          ),
        ),
    )

    const thrown = await getFacebookUser(ACCESS_TOKEN).catch(
      (error: unknown) => error,
    )

    expect(thrown).toBeInstanceOf(Error)
    expect(everythingObserved(thrown)).not.toContain(ACCESS_TOKEN)
  })
})
