import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  cache: new Map<string, unknown>(),
  get: vi.fn(),
}))

class MockHTTPError extends Error {
  readonly response: { status: number }
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.response = { status }
  }
}

vi.mock("ky", () => ({
  default: { get: state.get },
  HTTPError: MockHTTPError,
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheKeys: (key: string) =>
    Promise.resolve(state.cache.delete(key)),
  withCache: async (key: string, fn: () => Promise<unknown>) => {
    if (!state.cache.has(key)) {
      state.cache.set(key, await fn())
    }
    return state.cache.get(key)
  },
}))

const { loadElevenLabsVoices, safePreviewUrl } = await import("../voices")

const GOOD = "https://storage.googleapis.com/eleven-public/previews/a.mp3"
const voice = (id: string, extra: Record<string, unknown> = {}) => ({
  labels: { accent: "northern", gender: "female" },
  name: `Voice ${id}`,
  preview_url: GOOD,
  voice_id: id,
  ...extra,
})
const page = (voices: unknown[], next?: string) => ({
  json: async () => ({
    has_more: Boolean(next),
    next_page_token: next ?? null,
    voices,
  }),
})

beforeEach(() => {
  state.cache.clear()
  state.get.mockReset()
})

describe("safePreviewUrl", () => {
  test.each([
    [GOOD, GOOD],
    ["http://storage.googleapis.com/a.mp3", null],
    ["https://evil.example.com/a.mp3", null],
    ["https://storage.googleapis.com.evil.com/a.mp3", null],
    ["javascript:alert(1)", null],
    ["not a url", null],
    [null, null],
    [undefined, null],
  ])("%s -> %s", (url, expected) => {
    expect(safePreviewUrl(url)).toBe(expected)
  })
})

describe("loadElevenLabsVoices", () => {
  test("pages through the list with the page token and maps each voice", async () => {
    state.get
      .mockReturnValueOnce(page([voice("a")], "next-1"))
      .mockReturnValueOnce(page([voice("b")]))

    const voices = await loadElevenLabsVoices({
      apiKey: "k",
      workspaceId: "w1",
    })

    expect(voices.map((item) => item.voiceId)).toEqual(["a", "b"])
    expect(state.get).toHaveBeenCalledTimes(2)
    expect(state.get.mock.calls[0][1].searchParams).toEqual({
      include_total_count: false,
      page_size: 100,
    })
    expect(state.get.mock.calls[1][1].searchParams).toMatchObject({
      next_page_token: "next-1",
    })
    expect(state.get.mock.calls[0][1].headers).toEqual({ "xi-api-key": "k" })
    expect(voices[0]).toMatchObject({
      accent: "northern",
      gender: "female",
      name: "Voice a",
      previewUrl: GOOD,
    })
  })

  test("stops after 5 pages", async () => {
    state.get.mockImplementation(() => page([voice("x")], "more"))

    await loadElevenLabsVoices({ apiKey: "k", workspaceId: "w1" })

    expect(state.get).toHaveBeenCalledTimes(5)
  })

  test("plays the preview of the page's language (name or code), from one cache for every language, and drops a preview off the trusted host", async () => {
    const vi_ = "https://storage.googleapis.com/eleven-public/vi.mp3"
    const th = "https://storage.googleapis.com/eleven-public/th.mp3"
    state.get.mockImplementation(() =>
      page([
        voice("a", {
          verified_languages: [
            { language: "en", preview_url: GOOD },
            { language: "vi", preview_url: vi_ },
            { language: "th", preview_url: th },
          ],
        }),
        voice("b", { preview_url: "https://evil.example.com/b.mp3" }),
      ]),
    )
    const load = (language?: string) =>
      loadElevenLabsVoices({ apiKey: "k", language, workspaceId: "w1" })

    const none = await load()
    const vietnamese = await load("Vietnamese")
    const thai = await load("th")
    const unknown = await load("Klingon")

    expect(none[0]).toMatchObject({
      languages: ["en", "vi", "th"],
      previewUrl: GOOD,
    })
    expect(vietnamese[0].previewUrl).toBe(vi_)
    expect(thai[0].previewUrl).toBe(th)
    expect(unknown[0].previewUrl).toBe(GOOD)
    expect(vietnamese[1].previewUrl).toBeNull()
    expect(vietnamese[0]).not.toHaveProperty("languagePreviews")
    expect(state.get).toHaveBeenCalledTimes(1)
  })

  test("is cached per workspace, and refresh asks again", async () => {
    state.get.mockImplementation(() => page([voice("a")]))

    await loadElevenLabsVoices({ apiKey: "k", workspaceId: "w1" })
    await loadElevenLabsVoices({ apiKey: "k", workspaceId: "w1" })
    expect(state.get).toHaveBeenCalledTimes(1)

    await loadElevenLabsVoices({ apiKey: "k", workspaceId: "w2" })
    expect(state.get).toHaveBeenCalledTimes(2)

    await loadElevenLabsVoices({
      apiKey: "k",
      refresh: true,
      workspaceId: "w1",
    })
    expect(state.get).toHaveBeenCalledTimes(3)
  })

  test("a rejected key is a 409 and anything else a 502, never cached", async () => {
    state.get.mockImplementationOnce(() => {
      throw new MockHTTPError(401)
    })
    await expect(
      loadElevenLabsVoices({ apiKey: "k", workspaceId: "w1" }),
    ).rejects.toMatchObject({
      code: "elevenLabsKeyRejected",
      httpStatusCode: 409,
    })

    state.get.mockImplementationOnce(() => {
      throw new MockHTTPError(500)
    })
    await expect(
      loadElevenLabsVoices({ apiKey: "k", workspaceId: "w1" }),
    ).rejects.toMatchObject({
      code: "elevenLabsUnavailable",
      httpStatusCode: 502,
    })
    expect(state.cache.size).toBe(0)
  })
})
