import type { PlatformLlmGrant } from "@chatbotx.io/business/ai-platform-credential"
import {
  embed,
  generateImage,
  generateSpeech,
  generateText,
  RetryError,
  streamText,
} from "ai"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const admission = vi.hoisted(() => ({
  enabled: true,
  calls: [] as unknown[],
  callMetadata: [] as unknown[],
  outcomes: [] as [string, string][],
}))

vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => {
  const actual =
    await original<
      typeof import("@chatbotx.io/business/ai-platform-credential")
    >()
  return {
    ...actual,
    admitPlatformCall: (grant: unknown, call: unknown) => {
      admission.calls.push(grant)
      admission.callMetadata.push(call)
      if (!admission.enabled) {
        return Promise.reject(
          new actual.AiPlatformAdmissionError("notConfigured"),
        )
      }
      const requestId = `req-${admission.calls.length}`
      return Promise.resolve({
        requestId,
        settle: (outcome: string) => {
          admission.outcomes.push([requestId, outcome])
          return Promise.resolve()
        },
        release: () => {
          admission.outcomes.push([requestId, "released"])
          return Promise.resolve()
        },
      })
    },
  }
})

const {
  createAIImageModelInstance,
  createAIModelInstance,
  createAIProviderInstance,
  getAIModel,
  resolveDirectProviderAccess,
} = await import("../src/server/factory")
const { findAiPlatformError } = await import("../src/server/platform-model")
const { transcribeWithMuse } = await import("../src/server/muse-transcribe")
const { segmentImage } = await import("../src/server/sam")
const { AiPlatformAdmissionError } = await import(
  "@chatbotx.io/business/ai-platform-credential"
)

type RuntimeAIIntegration = Parameters<typeof getAIModel>[0]

const grant = (provider: PlatformLlmGrant["provider"]): PlatformLlmGrant => ({
  credentialKind: "agent",
  admissionKind: "llm",
  workspaceId: "ws-1",
  ownerId: "owner-1",
  provider,
  apiKey: `platform-${provider}-key`,
})

const platformRow = (provider: PlatformLlmGrant["provider"]) =>
  ({
    id: "int-1",
    workspaceId: "ws-1",
    auth: { authType: "platformManaged" },
    credentialSource: "platform",
    platformGrant: grant(provider),
  }) as unknown as RuntimeAIIntegration

const workspaceRow = () =>
  ({
    id: "int-2",
    workspaceId: "ws-1",
    auth: { authType: "secretText", secretText: "own-key" },
    credentialSource: "workspace",
  }) as unknown as RuntimeAIIntegration

const badRequest = async (_input: unknown, _init?: unknown) =>
  new Response(JSON.stringify({ error: { message: "nope" } }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })
const fetchMock = vi.fn(badRequest)

const requestUrl = (call: unknown[]) => {
  const input = call[0]
  if (input instanceof Request) {
    return input.url
  }
  return String(input)
}

beforeEach(() => {
  admission.enabled = true
  admission.calls = []
  admission.callMetadata = []
  admission.outcomes = []
  fetchMock.mockReset()
  fetchMock.mockImplementation(badRequest)
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("platform-aware model factory", () => {
  test("building an instance never runs admission", () => {
    const provider = createAIProviderInstance({
      model: platformRow("openai"),
      provider: "openai",
    })
    createAIModelInstance({
      model: platformRow("gemini"),
      provider: "gemini",
      modelId: "gemini-3.5-flash",
    })
    createAIImageModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-image-1",
    })
    expect(provider).toBeTypeOf("function")
    expect(admission.calls).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    "openai",
    "gemini",
    "claude",
    "deepseek",
    "openrouter",
    "muse",
  ] as const)("%s: each HTTP request is admitted exactly once", async (provider) => {
    const model = createAIModelInstance({
      model: platformRow(provider),
      provider,
      modelId: "some-model",
    })
    await expect(
      generateText({ model, prompt: "hi", maxRetries: 0 }),
    ).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(admission.calls).toEqual([grant(provider)])
  })

  test("sends the platform key, never the stored auth", async () => {
    const model = createAIModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-x",
    })
    await generateText({ model, prompt: "hi", maxRetries: 0 }).catch(
      () => undefined,
    )
    const init = fetchMock.mock.calls[0]?.[1] as { headers?: HeadersInit }
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer platform-openai-key")
  })

  test("getAIModel: embedding, speech and tools go through admission", async () => {
    const provider = getAIModel(platformRow("openai"), "openai")
    if (!("embedding" in provider && "speech" in provider)) {
      throw new Error("openai provider expected")
    }
    await expect(
      embed({
        model: provider.embedding("text-embedding-ada-002"),
        value: "x",
        maxRetries: 0,
      }),
    ).rejects.toThrow()
    await expect(
      generateSpeech({
        model: provider.speech("tts-1"),
        text: "hi",
        maxRetries: 0,
      }),
    ).rejects.toThrow()
    await expect(
      generateText({
        model: provider("gpt-x"),
        prompt: "news",
        tools: { web_search: provider.tools.webSearch({}) },
        maxRetries: 0,
      }),
    ).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(admission.calls).toHaveLength(3)
  })

  test("SDK retries are admitted one by one", async () => {
    const model = createAIModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-x",
    })
    fetchMock.mockImplementation(
      async () => new Response("unavailable", { status: 503 }),
    )
    await expect(
      generateText({ model, prompt: "hi", maxRetries: 1 }),
    ).rejects.toThrow()
    expect(fetchMock.mock.calls.length).toBe(admission.calls.length)
    expect(admission.calls.length).toBe(2)
  })

  test("each retry gets its own admission; the failed attempt is released", async () => {
    const model = createAIModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-x",
    })
    let attempt = 0
    fetchMock.mockImplementation(() => {
      attempt++
      return Promise.resolve(
        attempt === 1
          ? new Response("busy", { status: 429 })
          : new Response("not-json", { status: 200 }),
      )
    })
    await generateText({ model, prompt: "hi", maxRetries: 1 }).catch(
      () => undefined,
    )
    expect(admission.outcomes).toEqual([
      ["req-1", "released"],
      ["req-2", "succeeded"],
    ])
    expect(admission.callMetadata).toEqual([
      { model: "gpt-x", capability: "chat" },
      { model: "gpt-x", capability: "chat" },
    ])
  })

  test("a fetch that throws after it was called stays unknown (charged)", async () => {
    const { createPlatformAdmissionFetch } = await import(
      "../src/server/platform-model"
    )
    const base = vi.fn(() => Promise.reject(new TypeError("socket hang up")))
    const wrapped = createPlatformAdmissionFetch(
      grant("openai"),
      { model: "gpt-x", capability: "chat" },
      base,
    )
    await expect(wrapped("https://api.example.test/v1")).rejects.toThrow(
      "socket hang up",
    )
    expect(base).toHaveBeenCalledTimes(1)
    expect(admission.outcomes).toEqual([["req-1", "unknown"]])
  })

  test("a fetch that fails before connecting (DNS, refused, TLS) is released", async () => {
    const { createPlatformAdmissionFetch } = await import(
      "../src/server/platform-model"
    )
    const failure = (code: string) =>
      Object.assign(new TypeError("fetch failed"), { cause: { code } })
    for (const code of ["ENOTFOUND", "ECONNREFUSED", "CERT_HAS_EXPIRED"]) {
      admission.outcomes.length = 0
      admission.calls.length = 0
      const wrapped = createPlatformAdmissionFetch(
        grant("openai"),
        { model: "gpt-x", capability: "chat" },
        () => Promise.reject(failure(code)),
      )
      await expect(wrapped("https://api.example.test/v1")).rejects.toThrow(
        "fetch failed",
      )
      expect(admission.outcomes).toEqual([["req-1", "released"]])
    }
  })

  test("an abort before admission is never admitted; one during it is released unsent", async () => {
    const { createPlatformAdmissionFetch } = await import(
      "../src/server/platform-model"
    )
    const base = vi.fn(() => Promise.resolve(new Response("ok")))
    const wrapped = createPlatformAdmissionFetch(
      grant("openai"),
      { model: "gpt-x", capability: "chat" },
      base,
    )
    const early = new AbortController()
    early.abort()
    await expect(
      wrapped("https://api.example.test/v1", { signal: early.signal }),
    ).rejects.toBeDefined()
    expect(admission.calls).toHaveLength(0)

    const late = new AbortController()
    const pending = wrapped("https://api.example.test/v1", {
      signal: late.signal,
    })
    late.abort()
    await expect(pending).rejects.toBeDefined()
    expect(base).not.toHaveBeenCalled()
    expect(admission.outcomes).toEqual([["req-1", "released"]])
  })

  test("image and direct-access instances carry their own capability", () => {
    createAIImageModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-image-1",
      capability: "imageEdit",
    })
    const access = resolveDirectProviderAccess(platformRow("muse"), {
      provider: "muse",
      call: { model: "sam-3.1", capability: "imageSegment" },
    })
    expect(access.fetch).toBeTypeOf("function")
  })

  test("gate off between two requests of one instance blocks the second", async () => {
    const model = createAIModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-x",
    })
    await generateText({ model, prompt: "1", maxRetries: 0 }).catch(
      () => undefined,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)

    admission.enabled = false
    const error = await generateText({
      model,
      prompt: "2",
      maxRetries: 0,
    }).catch((caught: unknown) => caught)
    expect(findAiPlatformError(error)).toBeInstanceOf(AiPlatformAdmissionError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("a rejected admission sends nothing", async () => {
    admission.enabled = false
    const model = createAIModelInstance({
      model: platformRow("claude"),
      provider: "claude",
      modelId: "claude-sonnet-4-6",
    })
    const error = await generateText({ model, prompt: "hi" }).catch(
      (caught: unknown) => caught,
    )
    expect(findAiPlatformError(error)?.reason).toBe("notConfigured")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("BYOK instances behave as before: own key, no admission", async () => {
    const model = createAIModelInstance({
      model: workspaceRow(),
      provider: "openai",
      modelId: "gpt-x",
    })
    await generateText({ model, prompt: "hi", maxRetries: 0 }).catch(
      () => undefined,
    )
    expect(admission.calls).toHaveLength(0)
    const init = fetchMock.mock.calls[0]?.[1] as { headers?: HeadersInit }
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer own-key",
    )
  })

  test("a grant for another provider is refused", () => {
    expect(() =>
      createAIProviderInstance({
        model: platformRow("gemini"),
        provider: "openai",
      }),
    ).toThrow()
  })

  test("dall-e: one generation is admitted once; the image download is not", async () => {
    fetchMock.mockImplementation((input: unknown) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.includes("/images/generations")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [{ url: "https://cdn.example.test/a.png" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        )
      }
      return Promise.resolve(
        new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }),
      )
    })
    const model = createAIImageModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "dall-e-3",
    })
    await generateImage({ model, prompt: "cat", maxRetries: 0 }).catch(
      () => undefined,
    )
    expect(fetchMock.mock.calls.map(requestUrl)).toEqual([
      expect.stringContaining("/images/generations"),
      "https://cdn.example.test/a.png",
    ])
    expect(admission.calls).toHaveLength(1)
  })
})

describe("direct provider access (Muse)", () => {
  test("BYOK returns the own key and the base fetch", () => {
    const base = vi.fn()
    const access = resolveDirectProviderAccess(workspaceRow(), {
      provider: "openai",
      baseFetch: base as unknown as typeof fetch,
    })
    expect(access).toEqual({ apiKey: "own-key", fetch: base })
  })

  test("a rejected admission stops transcribeWithMuse before the network", async () => {
    admission.enabled = false
    const base = vi.fn()
    const access = resolveDirectProviderAccess(platformRow("muse"), {
      provider: "muse",
      baseFetch: base as unknown as typeof fetch,
    })
    const error = await transcribeWithMuse({
      apiKey: access.apiKey,
      fetch: access.fetch,
      audio: new Uint8Array(new ArrayBuffer(16)),
      model: "muse-voice-transcribe-1.0",
      sessionId: "s",
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AiPlatformAdmissionError)
    expect(base).not.toHaveBeenCalled()
  })

  test("a rejected admission stops segmentImage before the network", async () => {
    admission.enabled = false
    const base = vi.fn()
    const access = resolveDirectProviderAccess(platformRow("muse"), {
      provider: "muse",
      baseFetch: base as unknown as typeof fetch,
    })
    const error = await segmentImage({
      apiKey: access.apiKey,
      fetch: access.fetch,
      image: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      sourceSize: { width: 1, height: 1 },
      target: "car",
      signal: new AbortController().signal,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AiPlatformAdmissionError)
    expect(base).not.toHaveBeenCalled()
  })

  test("an admitted Muse request carries the platform key", async () => {
    // Drain the request body as a real server would.
    const base = vi.fn(async (input: unknown) => {
      if (input instanceof Request) {
        await input.arrayBuffer()
      }
      return new Response("{}", { status: 500 })
    })
    const access = resolveDirectProviderAccess(platformRow("muse"), {
      provider: "muse",
      baseFetch: base as unknown as typeof fetch,
    })
    expect(access.apiKey).toBe("platform-muse-key")
    await segmentImage({
      apiKey: access.apiKey,
      fetch: access.fetch,
      image: new Uint8Array([1]),
      mimeType: "image/png",
      sourceSize: { width: 1, height: 1 },
      target: "car",
      signal: new AbortController().signal,
    }).catch(() => undefined)
    expect(base).toHaveBeenCalledTimes(1)
    expect(admission.calls).toHaveLength(1)
  })
})

describe("findAiPlatformError", () => {
  test("finds it inside a RetryError", () => {
    const inner = new AiPlatformAdmissionError("disabled")
    const wrapped = new RetryError({
      message: "failed",
      reason: "maxRetriesExceeded",
      errors: [new Error("other"), inner],
    })
    expect(findAiPlatformError(wrapped)).toBe(inner)
    expect(findAiPlatformError(new Error("x", { cause: inner }))).toBe(inner)
    expect(findAiPlatformError(new Error("plain"))).toBeNull()
  })

  test("finds it from a streamText onError", async () => {
    admission.enabled = false
    const model = createAIModelInstance({
      model: platformRow("openai"),
      provider: "openai",
      modelId: "gpt-x",
    })
    let streamError: unknown
    const result = streamText({
      model,
      prompt: "hi",
      maxRetries: 0,
      onError: (event) => {
        streamError = event
      },
    })
    for await (const _part of result.fullStream) {
      // drain
    }
    expect(findAiPlatformError(streamError)?.reason).toBe("notConfigured")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
