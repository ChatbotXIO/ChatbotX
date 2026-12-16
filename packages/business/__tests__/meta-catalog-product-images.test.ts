import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  headObject: vi.fn(),
  upload: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  UploadValidationError: class extends Error {},
  uploader: { headObject: (...args: unknown[]) => mocks.headObject(...args) },
  uploadFileFromUrl: (...args: unknown[]) => mocks.upload(...args),
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))
vi.mock("../src/publish-destination/avatar", () => ({
  assertMetaCdnUrl: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({
    storageUrl: "https://files.example.com",
  }),
}))

const { storeMetaHostedImages } = await import(
  "../src/meta-catalog/product-images"
)

const STORED_PATH = /^public\/space\/7\/products\/meta\/[0-9a-f]{64}$/
const META = "https://scontent.fsgn2-7.fna.fbcdn.net/v/t45/1_n.jpg"
const product = (retailerId: string, ...urls: string[]) => ({
  images: urls.map((url) => ({ type: "link" as const, url })),
  name: retailerId,
  retailerId,
  sku: retailerId,
})
const urlsOf = (products: { images?: { url: string }[] }[]) =>
  products.map((item) => item.images?.map((image) => image.url))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.headObject.mockRejectedValue(new Error("NotFound"))
  mocks.upload.mockResolvedValue({})
})

describe("storeMetaHostedImages", () => {
  test("copies Meta's pictures and leaves the seller's own links alone", async () => {
    const own = "https://shop.example.com/a.jpg"
    const result = await storeMetaHostedImages("7", [
      product("one", `${META}?oe=1`, own),
    ])

    expect(mocks.upload).toHaveBeenCalledTimes(1)
    const path = mocks.upload.mock.calls[0]?.[1]
    expect(path).toMatch(STORED_PATH)
    expect(urlsOf(result)).toEqual([[`https://files.example.com/${path}`, own]])
  })

  test("a later import signs the same picture again: it keeps its address and is not downloaded twice", async () => {
    const [first] = urlsOf(
      await storeMetaHostedImages("7", [
        product("one", `${META}?stp=big&oe=1&oh=a&_nc_ohc=x`),
      ]),
    )
    mocks.headObject.mockResolvedValue({})
    const [second] = urlsOf(
      await storeMetaHostedImages("7", [
        product("one", `${META}?_nc_ohc=y&oe=2&oh=b&stp=big`),
      ]),
    )

    expect(second).toEqual(first)
    expect(mocks.upload).toHaveBeenCalledTimes(1)
  })

  test("two pictures behind one proxy path stay two pictures", async () => {
    const proxy = "https://external.xx.fbcdn.net/safe_image.php"
    const [urls] = urlsOf(
      await storeMetaHostedImages("7", [
        product("one", `${proxy}?url=a&oe=1`, `${proxy}?url=b&oe=1`),
      ]),
    )

    expect(new Set(urls).size).toBe(2)
  })

  test("a picture that cannot be copied keeps Meta's link and the import goes on", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("down"))
    const result = await storeMetaHostedImages("7", [
      product("one", `${META}?oe=1`),
    ])

    expect(urlsOf(result)).toEqual([[`${META}?oe=1`]])
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ failed: 1, total: 1 }),
      expect.any(String),
    )
  })
})
