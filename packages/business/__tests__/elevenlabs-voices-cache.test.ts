import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  invalidateCacheKeys: vi.fn(),
  withCache: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheKeys: mocks.invalidateCacheKeys,
  withCache: mocks.withCache,
}))

const { invalidateElevenLabsVoices, loadElevenLabsVoices } = await import(
  "../src/integration-elevenlabs/voices"
)

const VOICES_KEY = /^elevenlabs:voices:ws-1:/

const cacheKeyOf = async (apiKey: string, refresh = false) => {
  await loadElevenLabsVoices({ apiKey, refresh, workspaceId: "ws-1" })
  return mocks.withCache.mock.calls.at(-1)?.[0]
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.withCache.mockResolvedValue([])
})

describe("ElevenLabs voice list cache", () => {
  test("is kept per key, so a list read with the old key while a reconnect commits is never served for the new key", async () => {
    const oldKey = await cacheKeyOf("old-key")
    const newKey = await cacheKeyOf("new-key")

    expect(oldKey).toMatch(VOICES_KEY)
    expect(newKey).not.toBe(oldKey)
    expect(await cacheKeyOf("old-key")).toBe(oldKey)
    expect(JSON.stringify(mocks.withCache.mock.calls)).not.toContain("old-key")
  })

  test("refresh and disconnect forget the list of that key", async () => {
    const key = await cacheKeyOf("k", true)
    await invalidateElevenLabsVoices({ apiKey: "k", workspaceId: "ws-1" })

    expect(mocks.invalidateCacheKeys.mock.calls).toEqual([[key], [key]])
  })
})
