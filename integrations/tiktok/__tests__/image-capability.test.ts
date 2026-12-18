import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.fn()
const store = new Map<string, unknown>()

vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ get }),
}))

// A shared store with a TTL, as the real one: a value is read back, and only a
// defined result is written.
const withCache = vi.fn(
  async (
    key: string,
    fn: () => Promise<unknown>,
    _options?: { ttl?: number },
  ) => {
    if (store.has(key)) {
      return store.get(key)
    }
    const result = await fn()
    if (result !== undefined && result !== null) {
      store.set(key, result)
    }
    return result
  },
)
vi.mock("@chatbotx.io/redis", () => ({ withCache }))

const { isImageSendAllowed } = await import("../src/apis/capability")

const answer = (capabilityResult: boolean | undefined) => ({
  code: 0,
  data: {
    capability_infos: [
      { capability_type: "IMAGE_SEND", capability_result: capabilityResult },
    ],
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
})

describe("isImageSendAllowed", () => {
  test("asks TikTok for IMAGE_SEND of this single conversation", async () => {
    get.mockResolvedValue(answer(true))

    await isImageSendAllowed("token", "biz-1", "conv-1")

    expect(get).toHaveBeenCalledWith("business/message/capabilities/get/", {
      searchParams: {
        business_id: "biz-1",
        conversation_id: "conv-1",
        conversation_type: "SINGLE",
        capability_types: '["IMAGE_SEND"]',
      },
    })
  })

  test("yes allows images", async () => {
    get.mockResolvedValue(answer(true))

    await expect(isImageSendAllowed("token", "biz-1", "conv-1")).resolves.toBe(
      true,
    )
  })

  test("no refuses images", async () => {
    get.mockResolvedValue(answer(false))

    await expect(isImageSendAllowed("token", "biz-1", "conv-1")).resolves.toBe(
      false,
    )
  })

  test.each([
    [
      "no answer for the capability",
      { code: 0, data: { capability_infos: [] } },
    ],
    ["a non-zero code", { code: 40_001, message: "nope" }],
  ])("%s is unknown and allows images", async (_name, response) => {
    get.mockResolvedValue(response)

    await expect(isImageSendAllowed("token", "biz-1", "conv-1")).resolves.toBe(
      true,
    )
  })

  test("a failing call is unknown, allows images and is not cached", async () => {
    get.mockRejectedValueOnce(new Error("network"))
    get.mockResolvedValueOnce(answer(false))

    await expect(isImageSendAllowed("token", "biz-1", "conv-1")).resolves.toBe(
      true,
    )
    await expect(isImageSendAllowed("token", "biz-1", "conv-1")).resolves.toBe(
      false,
    )
  })

  test("a known answer is cached for a day per conversation in the shared store", async () => {
    get.mockResolvedValue(answer(false))

    await isImageSendAllowed("token", "biz-1", "conv-1")
    await isImageSendAllowed("token", "biz-1", "conv-1")
    await isImageSendAllowed("token", "biz-1", "conv-2")

    expect(get).toHaveBeenCalledTimes(2)
    expect(withCache.mock.calls[0]?.[0]).toBe("tiktok:image-send:biz-1:conv-1")
    expect(withCache.mock.calls[0]?.[2]).toEqual({ ttl: 86_400 })
  })

  test("an unknown answer is not cached", async () => {
    get.mockResolvedValue({ code: 0, data: { capability_infos: [] } })

    await isImageSendAllowed("token", "biz-1", "conv-1")
    await isImageSendAllowed("token", "biz-1", "conv-1")

    expect(get).toHaveBeenCalledTimes(2)
  })
})
