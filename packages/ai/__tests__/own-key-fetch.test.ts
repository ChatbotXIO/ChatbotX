import { embed, generateImage, generateText } from "ai"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claims: new Set<string>(),
  set: vi.fn(),
  add: vi.fn(),
  fetch: vi.fn(),
  ssrf: vi.fn(),
  pinnedGet: vi.fn(),
  embeddingProvider: vi.fn(),
}))

// The notice runs for real down to its Redis claim and its queue.
vi.mock("@chatbotx.io/redis", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/redis")>()),
  cacheConnections: {
    useExisting: async () => ({ set: mocks.set, del: vi.fn() }),
  },
  withCache: (_key: string, read: () => Promise<unknown>) => read(),
}))
vi.mock("@chatbotx.io/worker-config", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/worker-config")>()),
  notificationQueue: { add: mocks.add },
}))
vi.mock("@chatbotx.io/database/client", async (importActual) => {
  const row = {
    auth: { authType: "secretText", secretText: "own-key" },
    workspaceId: "ws-1",
  }
  return {
    ...(await importActual<typeof import("@chatbotx.io/database/client")>()),
    db: {
      query: {
        integrationGeminiModel: { findFirst: async () => row },
        integrationOpenaiModel: { findFirst: async () => row },
        workspaceModel: {
          findFirst: async () => ({ id: "ws-1", ownerId: "owner-1" }),
        },
      },
    },
  }
})
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: {
    getEmbeddingAvailability: async () => ({
      kind: "own",
      provider: mocks.embeddingProvider(),
    }),
  },
}))
vi.mock("@chatbotx.io/business/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.ssrf,
}))
vi.mock("@chatbotx.io/business/net/pinned-fetch", () => ({
  pinnedGet: mocks.pinnedGet,
}))

const { createAIImageModelInstance, createAIModelInstance } = await import(
  "../src/server/factory"
)
const { createOwnKeyFetch } = await import("../src/server/own-key-fetch")
const { createOpenaiCompatibleModelInstance } = await import(
  "../src/server/openai-compatible"
)
const { resolveEmbeddingModel } = await import("../src/server/embedding-model")
const { BILLING_CODES } = await import("../src/core/provider-errors")
const { platformProviderOf } = await import(
  "../src/server/platform/language-model"
)

type Row = Parameters<typeof createAIModelInstance>[0]["model"]
type CompatibleRow = Parameters<
  typeof createOpenaiCompatibleModelInstance
>[0]["integration"]

const row = {
  auth: { authType: "secretText", secretText: "own-key" },
  workspaceId: "ws-1",
} as Row
const compatibleRow = (overrides: Partial<CompatibleRow> = {}) =>
  ({
    id: "conn-1",
    auth: row.auth,
    baseURL: "https://llm.example.com/v1",
    name: "My endpoint",
    preset: "custom",
    workspaceId: "ws-1",
    ...overrides,
  }) as CompatibleRow

const chat = (
  provider: string,
  modelId: string,
  model = createAIModelInstance({ model: row, modelId, provider }),
) => generateText({ maxRetries: 0, model, prompt: "hi" })
const compatible = (overrides?: Partial<CompatibleRow>) =>
  generateText({
    maxRetries: 0,
    model: createOpenaiCompatibleModelInstance({
      integration: compatibleRow(overrides),
      modelId: "m",
    }),
    prompt: "hi",
  })
const image = (provider: string, modelId: string) =>
  generateImage({
    maxRetries: 0,
    model: createAIImageModelInstance({ model: row, modelId, provider }),
    prompt: "a cat",
  })
const embedding = async (provider = "openai") => {
  mocks.embeddingProvider.mockReturnValue(provider)
  return embed({
    maxRetries: 0,
    model: (await resolveEmbeddingModel("ws-1")).model,
    value: "hi",
  })
}

const answer = (status: number, body: unknown) => () =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    }),
  )
const error = (fields: Record<string, unknown> = {}) => ({
  error: { message: "refused", type: "x", ...fields },
})
/** Lets the unawaited report finish. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))
const hang = () => new Promise<never>(() => undefined)

const notices = () =>
  mocks.add.mock.calls.map(([, job]) => `${job.data.keyId}:${job.data.channel}`)
const oneNotice = (keyId: string) => [`${keyId}:push`, `${keyId}:email`]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.claims.clear()
  mocks.set.mockImplementation((key: string) => {
    const isNew = !mocks.claims.has(key)
    mocks.claims.add(key)
    return Promise.resolve(isNew ? "OK" : null)
  })
  mocks.add.mockResolvedValue({})
  vi.stubGlobal("fetch", mocks.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const factories = [
  ["the provider factory (chat)", () => chat("openai", "gpt-4o"), "openai"],
  [
    "the provider factory (image)",
    () => image("openai", "gpt-image-1"),
    "openai",
  ],
  [
    "the provider factory (DALL-E, own fetch)",
    () => image("openai", "dall-e-3"),
    "openai",
  ],
  [
    "the OpenAI-compatible factory",
    () => compatible(),
    "openaiCompatible:conn-1",
  ],
  ["the embedding factory", () => embedding(), "openai"],
  ["the embedding factory (Gemini)", () => embedding("gemini"), "gemini"],
] as const

describe.each(factories)("%s", (_name, call, keyId) => {
  test.each([
    ["401", 401, error()],
    ["402", 402, error()],
    ["403", 403, error()],
    ["429 insufficient_quota", 429, error({ code: "insufficient_quota" })],
  ])("%s raises one notice", async (_status, status, body) => {
    mocks.fetch.mockImplementation(answer(status, body))
    // The SDK still reads the provider's own answer.
    await expect(call()).rejects.toMatchObject({
      responseBody: JSON.stringify(body),
      statusCode: status,
    })
    await flush()
    expect(notices()).toEqual(oneNotice(keyId))

    await expect(call()).rejects.toThrow()
    await flush()
    expect(notices()).toHaveLength(2)
  })

  test.each([
    ["a plain 429", answer(429, error({ code: "rate_limit_exceeded" }))],
    ["a 500", answer(500, error())],
    ["a bad request", answer(400, error({ code: "invalid_request" }))],
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
  ])("%s raises none", async (_case, respond) => {
    mocks.fetch.mockImplementation(respond)
    await expect(call()).rejects.toThrow()
    await flush()
    expect(mocks.fetch).toHaveBeenCalled()
    expect(mocks.set).not.toHaveBeenCalled()
    expect(notices()).toEqual([])
  })

  // Ends only if the call does not wait for Redis.
  test("Redis that hangs does not hold the answer", {
    timeout: 5000,
  }, async () => {
    mocks.set.mockImplementation(hang)
    mocks.fetch.mockImplementation(answer(401, error()))
    await expect(call()).rejects.toMatchObject({ statusCode: 401 })
    await flush()
    expect(mocks.set).toHaveBeenCalled()
  })
})

test("DALL-E keeps its own fetch: no response_format is sent", async () => {
  mocks.fetch.mockImplementation(
    answer(200, { data: [{ b64_json: "iVBORw==" }] }),
  )
  await image("openai", "dall-e-3")
  const [url, init] = mocks.fetch.mock.calls[0] ?? []
  expect(String(url)).toContain("/images/generations")
  const sent = JSON.parse(init.body)
  expect(sent).toMatchObject({ model: "dall-e-3", prompt: "a cat" })
  expect(sent).not.toHaveProperty("response_format")
})

describe("a 429 body that is huge or goes silent", () => {
  const MANY_CHUNKS = 200
  /** Many chunks (finite, so a reader without a limit fails here instead of hanging), or silence. */
  const bodyOf = (chunk: Uint8Array | null) => {
    const state = { cancelled: false, pulled: 0 }
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        state.cancelled = true
      },
      pull: async (controller) => {
        if (!chunk) {
          await hang()
          return
        }
        state.pulled += 1
        controller.enqueue(chunk)
        if (state.pulled === MANY_CHUNKS) {
          controller.close()
        }
      },
    })
    mocks.fetch.mockResolvedValue(new Response(body, { status: 429 }))
    return state
  }
  const key = { keyId: "k", keyName: "K", workspaceId: "ws-1" }

  test("is read up to a limit, and the caller can cancel its copy", async () => {
    const state = bodyOf(new Uint8Array(32 * 1024))
    const response = await createOwnKeyFetch(key)("https://a.example.com")
    await flush()
    expect(state.pulled).toBeLessThan(6)

    await response.body?.cancel()
    expect(state.cancelled).toBe(true)
    expect(notices()).toEqual([])
  })

  test("is given up on after a while", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const state = bodyOf(null)
      const response = await createOwnKeyFetch(key)("https://a.example.com")
      let isSettled = false
      response.body
        ?.cancel()
        .then(() => {
          isSettled = true
        })
        .catch(() => undefined)
      await vi.advanceTimersByTimeAsync(4900)
      expect(isSettled).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      expect(isSettled).toBe(true)
      expect(state.cancelled).toBe(true)
      expect(notices()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

test.each([
  ...BILLING_CODES,
  "billing_hard_limit_reached",
  "billing_not_active",
  "credit_balance_too_low",
  "invalid_api_key",
])("the code %s is a rejected key, in a 429 and a 400", async (code) => {
  for (const status of [429, 400]) {
    mocks.claims.clear()
    mocks.add.mockClear()
    mocks.fetch.mockImplementation(answer(status, error({ code })))
    await expect(compatible()).rejects.toThrow()
    await flush()
    expect(notices()).toEqual(oneNotice("openaiCompatible:conn-1"))
  }
})

describe("the notice", () => {
  test("goes to the workspace owner and names the key", async () => {
    mocks.fetch.mockImplementation(answer(401, error()))
    await expect(compatible()).rejects.toThrow()
    await flush()
    expect(mocks.add.mock.calls[0]?.[1].data).toEqual({
      alert: "keyRejected",
      channel: "push",
      keyId: "openaiCompatible:conn-1",
      keyName: "My endpoint",
      ownerId: "owner-1",
      workspaceId: "ws-1",
    })
  })

  test("is separate for each provider and each connection", async () => {
    mocks.fetch.mockImplementation(answer(401, error()))
    await expect(chat("openai", "gpt-4o")).rejects.toThrow()
    await expect(chat("deepseek", "deepseek-flash")).rejects.toThrow()
    await expect(compatible()).rejects.toThrow()
    await expect(compatible({ id: "conn-2" })).rejects.toThrow()
    await flush()
    expect(mocks.add).toHaveBeenCalledTimes(8)
  })
})

describe("what each provider means by a rejected key", () => {
  test.each([
    [
      "Gemini's 400 for a wrong key",
      () => chat("gemini", "gemini-3.5-flash"),
      400,
      { error: { message: "no", details: [{ reason: "API_KEY_INVALID" }] } },
      true,
    ],
    [
      "Gemini's 429 without prepaid credit",
      () => chat("gemini", "gemini-3.5-flash"),
      429,
      { error: { message: "Your prepayment credits are depleted." } },
      true,
    ],
    [
      "Gemini's 429 that may be the rate limit",
      () => chat("gemini", "gemini-3.5-flash"),
      429,
      { error: { message: "You exceeded your current quota" } },
      false,
    ],
    [
      "Claude's 400 without credit",
      () => chat("claude", "claude-sonnet-4-6"),
      400,
      error({ message: "Your credit balance is too low to access the API." }),
      true,
    ],
    [
      "Gemini's 429 over the monthly spending cap",
      () => chat("gemini", "gemini-3.5-flash"),
      429,
      error({
        message: "Your project has exceeded its monthly spending cap.",
      }),
      true,
    ],
    [
      "Claude's 400 over the organization's own spend limit",
      () => chat("claude", "claude-sonnet-4-6"),
      400,
      error({
        message:
          "You have reached your specified API usage limits. You will regain access on 2026-09-01.",
        type: "invalid_request_error",
      }),
      true,
    ],
    [
      "Claude's 400 over the workspace's own spend limit",
      () => chat("claude", "claude-sonnet-4-6"),
      400,
      error({
        message: "You have reached your specified workspace API usage limits.",
        type: "invalid_request_error",
      }),
      true,
    ],
    [
      "Claude's 429 over the tier's monthly cap",
      () => chat("claude", "claude-sonnet-4-6"),
      429,
      error({
        details: { error_code: "enforced_spend_limit_reached" },
        type: "rate_limit_error",
      }),
      true,
    ],
    [
      "Claude's 429 for a rate limit",
      () => chat("claude", "claude-sonnet-4-6"),
      429,
      error({
        details: { error_code: "ramp_limit_exceeded" },
        message: "You will regain access soon.",
        type: "rate_limit_error",
      }),
      false,
    ],
    [
      "a body with only a type",
      () => compatible(),
      429,
      { error: { message: "no", type: "insufficient_quota" } },
      true,
    ],
    [
      "a message saying the key is invalid",
      () => compatible(),
      400,
      { error: { message: "Invalid API key." } },
      true,
    ],
    [
      "a code quoted elsewhere in the body",
      () => compatible(),
      400,
      {
        error: { message: "bad", param: { code: "invalid_api_key" } },
        example: { error: { code: "insufficient_quota" } },
      },
      false,
    ],
    [
      "an error in a list",
      () => compatible(),
      400,
      [{ error: { message: "no", details: [{ reason: "API_KEY_INVALID" }] } }],
      true,
    ],
    [
      "a 400 whose error is only a text",
      () => compatible(),
      400,
      { error: "Incorrect API key provided" },
      true,
    ],
    [
      "OpenRouter's 401",
      () => chat("openrouter", "a/b"),
      401,
      { error: { code: 401, message: "no" } },
      true,
    ],
    [
      "OpenRouter's 403, maybe a blocked prompt",
      () => chat("openrouter", "a/b"),
      403,
      { error: { code: 403, message: "flagged" } },
      false,
    ],
    [
      "OpenRouter's 403 through a compatible connection",
      () => compatible({ baseURL: "https://openrouter.ai/api/v1" }),
      403,
      { error: { message: "flagged" } },
      false,
    ],
    ["a body that is not JSON", () => compatible(), 429, "slow down", false],
  ])("%s", async (_name, call, status, body, isRejected) => {
    mocks.fetch.mockImplementation(answer(status, body))
    await expect(call()).rejects.toThrow()
    await flush()
    expect(mocks.fetch).toHaveBeenCalled()
    expect(mocks.add).toHaveBeenCalledTimes(isRejected ? 2 : 0)
  })
})

describe("calls that are not on an own key", () => {
  test.each([
    401, 402,
  ])("the platform's or a reseller's key answering %s raises none", async (status) => {
    mocks.fetch.mockImplementation(answer(status, error()))
    const provider = platformProviderOf({
      apiKey: "platform-key",
      provider: "openai",
    } as Parameters<typeof platformProviderOf>[0])
    await expect(
      generateText({ maxRetries: 0, model: provider("m"), prompt: "hi" }),
    ).rejects.toMatchObject({ statusCode: status })
    await flush()
    expect(mocks.set).not.toHaveBeenCalled()
  })

  test("a connection without a key has none to reject", async () => {
    mocks.fetch.mockImplementation(answer(401, error()))
    await expect(compatible({ auth: null })).rejects.toThrow("refused")
    await flush()
    expect(mocks.set).not.toHaveBeenCalled()
  })
})

describe("a picture answered as a URL (Muse)", () => {
  const url = "https://cdn.example.com/a.png"
  beforeEach(() => {
    mocks.fetch.mockImplementation(answer(200, { data: [{ url }] }))
    mocks.ssrf.mockResolvedValue({ unsafe: false, resolvedIps: ["1.2.3.4"] })
  })

  test("is downloaded from the checked address", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71])
    mocks.pinnedGet.mockResolvedValue(new Response(bytes))
    const result = await image("muse", "muse-image-1.0")
    expect(result.image.uint8Array).toEqual(bytes)
    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({ address: "1.2.3.4", url }),
    )
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  test("sends the caller's headers and abort signal", async () => {
    mocks.pinnedGet.mockResolvedValue(new Response("x"))
    const { signal } = new AbortController()
    await createOwnKeyFetch({ keyId: "k", keyName: "K", workspaceId: "ws-1" })(
      url,
      { headers: { "X-Trace": "t" }, redirect: "manual", signal },
    )
    expect(mocks.pinnedGet).toHaveBeenCalledExactlyOnceWith({
      address: "1.2.3.4",
      headers: { "x-trace": "t" },
      signal,
      url,
    })
    expect(mocks.pinnedGet.mock.calls[0]?.[0].signal).toBe(signal)
  })

  test.each([
    [
      "lookupFailed",
      "AI provider file host could not be resolved: cdn.example.com",
    ],
    [undefined, "AI provider file host is not allowed: cdn.example.com"],
  ])("a host that is refused (%s) is named without the rest of the URL", async (reason, message) => {
    mocks.ssrf.mockResolvedValue({ unsafe: true, reason })
    const failure = await createOwnKeyFetch({
      keyId: "k",
      keyName: "K",
      workspaceId: "ws-1",
    })(`${url}?signature=secret`, { redirect: "manual" }).catch(
      (err: unknown) => err,
    )
    expect(failure).toEqual(new Error(message))
  })

  test("a refused download is not a rejected key", async () => {
    mocks.pinnedGet.mockResolvedValue(new Response("no", { status: 403 }))
    await expect(image("muse", "muse-image-1.0")).rejects.toThrow()
    await flush()
    expect(mocks.pinnedGet).toHaveBeenCalled()
    expect(mocks.set).not.toHaveBeenCalled()
  })

  test("a private address is never requested", async () => {
    mocks.ssrf.mockResolvedValue({ unsafe: true })
    await expect(image("muse", "muse-image-1.0")).rejects.toThrow()
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })
})
