import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  pinnedGet: vi.fn(),
  postFormData: vi.fn(),
}))

vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ postFormData: mocks.postFormData }),
}))
vi.mock("@chatbotx.io/utils/net/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/ssrf-guard")
  >()),
  checkSsrfSafety: (url: string) => mocks.check(url),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: mocks.pinnedGet,
}))

const { checkSsrfSafety } = await vi.importActual<
  typeof import("@chatbotx.io/utils/net/ssrf-guard")
>("@chatbotx.io/utils/net/ssrf-guard")
const { uploadAttachment } = await import("../src/apis/attachment")
const { uploadCommentImage } = await import("../src/apis/comment")

const PUBLIC_IP = "93.184.216.34"
const OWN_STORAGE_URL = "http://localhost:3123/storage/ws-1/photo.png"
const PUBLIC_URL = "https://files.example/photo.png"
const originalFetch = globalThis.fetch
const fetchMock = vi.fn()
const savedEnv = { ...process.env }

const image = () =>
  new Response("image", { headers: { "content-type": "image/png" } })

const uploadedFile = (): File => {
  const form = mocks.postFormData.mock.calls[0]?.[1] as FormData
  return form.get("file") as File
}

const uploads = [
  {
    name: "uploadAttachment",
    upload: (url: string) => uploadAttachment("token", "biz-1", url, "a.png"),
    response: { code: 0, data: { media_id: "media-1" } },
  },
  {
    name: "uploadCommentImage",
    upload: (url: string) =>
      uploadCommentImage("token", { businessId: "biz-1", imageUrl: url }),
    response: { code: 0, data: { image_uri: "uri-1" } },
  },
]

beforeEach(() => {
  Reflect.deleteProperty(process.env, "NEXT_PUBLIC_BUILDER_URL")
  mocks.check.mockReset()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockReset()
  mocks.pinnedGet.mockImplementation(async () => image())
  mocks.postFormData.mockReset()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => image())
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  process.env = { ...savedEnv }
})

describe.each(uploads)("$name image download", ({ response, upload }) => {
  beforeEach(() => {
    mocks.postFormData.mockResolvedValue(response)
  })

  test.each([
    "http://127.0.0.1/a.png",
    "http://10.0.0.5/a.png",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/a.png",
    "http://localhost:3123/other/a.png",
  ])("refuses %s and uploads nothing", async (url) => {
    await expect(upload(url)).rejects.toThrow("Failed to fetch image")

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.postFormData).not.toHaveBeenCalled()
  })

  test("refuses a redirect from own storage to a private address", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.redirect("http://127.0.0.1/secret", 302),
    )

    await expect(upload(OWN_STORAGE_URL)).rejects.toThrow(
      "Failed to fetch image",
    )
    expect(mocks.postFormData).not.toHaveBeenCalled()
  })

  test("downloads a file from own storage on localhost", async () => {
    await upload(OWN_STORAGE_URL)

    expect(mocks.check).not.toHaveBeenCalled()
    expect(uploadedFile().type).toBe("image/png")
    expect(mocks.postFormData).toHaveBeenCalledTimes(1)
  })

  test("still sends a normal public file", async () => {
    await upload(PUBLIC_URL)

    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({ address: PUBLIC_IP }),
    )
    expect(uploadedFile().type).toBe("image/png")
  })

  test("fails with the same message on a failed answer", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))

    await expect(upload(OWN_STORAGE_URL)).rejects.toThrow(
      "Failed to fetch image",
    )
  })
})

describe("uploadAttachment file name", () => {
  test("names the uploaded file", async () => {
    mocks.postFormData.mockResolvedValue({
      code: 0,
      data: { media_id: "media-1" },
    })

    await uploadAttachment("token", "biz-1", OWN_STORAGE_URL, "menu.png")

    expect(uploadedFile().name).toBe("menu.png")
  })
})
