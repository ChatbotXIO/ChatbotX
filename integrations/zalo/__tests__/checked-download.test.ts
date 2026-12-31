import type { Context } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  pinnedGet: vi.fn(),
  storeIncomingImage: vi.fn(),
}))

vi.mock("@chatbotx.io/utils/store-incoming-image", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/store-incoming-image")
  >()),
  storeIncomingImage: mocks.storeIncomingImage,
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
const { getMessageAttachmentEntity, uploadAttachment } = await import(
  "../src/api/message"
)
const { fetchAndReuploadImage } = await import("../src/lib/image")

const PUBLIC_IP = "93.184.216.34"
const CDN_URL = "https://photo-stal-1.zdn.vn/photo.jpg"
const UNKNOWN_URL = "https://files.example/photo.jpg"
const BYTES = new Uint8Array([1, 2, 3, 4])
const OA_TOKEN = "oa-token"
const ATTACHMENT_USER_AGENT = "Mozilla/5.0 (compatible; ChatbotX/1.0)"

const ctx = {
  storagePrefix: "workspace-1",
  mediaStoragePrefix: "public/zalo/ws-1/int-1/2026/12/09",
  uploader: { putObject: vi.fn() },
  auth: { tokens: { accessToken: OA_TOKEN } },
} as unknown as Context<never>

const imageResponse = () =>
  new Response(BYTES, { headers: { "content-type": "image/jpeg" } })

const serveCdn = () => {
  const seen: { authorization: string | null; userAgent: string | null }[] = []
  server.use(
    http.get(CDN_URL, ({ request }) => {
      seen.push({
        authorization: request.headers.get("authorization"),
        userAgent: request.headers.get("user-agent"),
      })
      return new HttpResponse(BYTES, {
        headers: { "content-type": "image/jpeg" },
      })
    }),
  )
  return seen
}

const downloadAttachment = (url: string) =>
  getMessageAttachmentEntity({
    ctx,
    attachment: { type: "image", payload: { url } } as never,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockImplementation(async () => imageResponse())
  mocks.storeIncomingImage.mockImplementation(
    async ({ key, bytes }: { key: string; bytes: ArrayBuffer }) => ({
      originPath: key,
      mimeType: "image/jpeg",
      size: bytes.byteLength,
      optimized: false,
    }),
  )
})

describe("zalo incoming attachment — checked download", () => {
  test.each([
    "http://127.0.0.1/a.jpg",
    "http://169.254.169.254/latest",
    "http://10.0.0.8/a.jpg",
    "http://[::1]/a.jpg",
  ])("refuses %s and stores nothing", async (url) => {
    await expect(downloadAttachment(url)).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })

  test("downloads an unknown public host without the token", async () => {
    await downloadAttachment(UNKNOWN_URL)

    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.headers).toEqual({ "User-Agent": ATTACHMENT_USER_AGENT })
    expect(mocks.storeIncomingImage).toHaveBeenCalledTimes(1)
  })

  test("sends the token to a Zalo CDN host, requested directly", async () => {
    const seen = serveCdn()

    await downloadAttachment(CDN_URL)

    expect(seen).toEqual([
      {
        authorization: `Bearer ${OA_TOKEN}`,
        userAgent: ATTACHMENT_USER_AGENT,
      },
    ])
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("downloads from a Zalo CDN host while the DNS lookup fails", async () => {
    mocks.check.mockResolvedValue({ unsafe: true, reason: "lookupFailed" })
    serveCdn()

    await downloadAttachment(CDN_URL)

    expect(mocks.check).not.toHaveBeenCalled()
    expect(mocks.storeIncomingImage).toHaveBeenCalledTimes(1)
  })

  test("refuses a redirect from the CDN to a private address", async () => {
    server.use(
      http.get(
        CDN_URL,
        () =>
          new HttpResponse(null, {
            headers: { location: "http://169.254.169.254/latest" },
            status: 302,
          }),
      ),
    )

    await expect(downloadAttachment(CDN_URL)).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })

  test("does not send the token on a redirect from the CDN to another host", async () => {
    server.use(
      http.get(
        CDN_URL,
        () =>
          new HttpResponse(null, {
            headers: { location: UNKNOWN_URL },
            status: 302,
          }),
      ),
    )

    await downloadAttachment(CDN_URL)

    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.headers).not.toHaveProperty("Authorization")
  })

  test("keeps the error for a non-OK answer", async () => {
    mocks.pinnedGet.mockResolvedValue(new Response("no", { status: 404 }))

    await expect(downloadAttachment(UNKNOWN_URL)).rejects.toThrow(
      "Failed to fetch attachment: 404",
    )
  })

  test("refuses a body over the size cap", async () => {
    mocks.pinnedGet.mockResolvedValue(
      new Response(BYTES, {
        headers: {
          "content-length": String(101 * 1024 * 1024),
          "content-type": "image/jpeg",
        },
      }),
    )

    await expect(downloadAttachment(UNKNOWN_URL)).rejects.toThrow()

    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })
})

describe("zalo avatar — checked download", () => {
  const download = (avatarUrl: string) =>
    fetchAndReuploadImage({ ctx, avatarUrl })

  test("refuses a private address", async () => {
    await expect(download("http://127.0.0.1/a.jpg")).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("sends the token to a Zalo CDN host only", async () => {
    const seen = serveCdn()

    await download(CDN_URL)
    await download(UNKNOWN_URL)

    expect(seen).toEqual([
      { authorization: `Bearer ${OA_TOKEN}`, userAgent: "node" },
    ])
    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.headers).toEqual({ "User-Agent": "node" })
  })

  test("returns nothing for a non-OK answer", async () => {
    mocks.pinnedGet.mockResolvedValue(new Response("no", { status: 404 }))

    await expect(download(UNKNOWN_URL)).resolves.toBeUndefined()
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })
})

describe("zalo outgoing upload — checked download", () => {
  const auth = { tokens: { accessToken: OA_TOKEN } } as never

  test.each([
    "http://127.0.0.1/a.jpg",
    "http://169.254.169.254/latest",
    "http://localhost:9999/a.jpg",
  ])("refuses to fetch %s", async (url) => {
    await expect(uploadAttachment(auth, "image", url)).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("fetches a file of this server's own storage on localhost", async () => {
    const png = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1,
      0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    ])
    server.use(
      http.get(
        "http://localhost:3123/storage/ws/a.png",
        () =>
          new HttpResponse(png, { headers: { "content-type": "image/png" } }),
      ),
      http.post("https://openapi.zalo.me/v2.0/oa/upload/image", () =>
        HttpResponse.json({ data: { attachment_id: "att-1" }, error: 0 }),
      ),
    )

    const result = await uploadAttachment(
      auth,
      "image",
      "http://localhost:3123/storage/ws/a.png",
    )

    expect(result).toMatchObject({ data: { attachment_id: "att-1" } })
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("fetches another public host through the checked path", async () => {
    mocks.pinnedGet.mockResolvedValue(
      new Response("not an image", {
        headers: { "content-type": "application/pdf" },
      }),
    )
    server.use(
      http.post("https://openapi.zalo.me/v2.0/oa/upload/file", () =>
        HttpResponse.json({ data: { token: "file-1" }, error: 0 }),
      ),
    )

    await uploadAttachment(auth, "file", "https://files.example/a.pdf", "a.pdf")

    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.url).toBe("https://files.example/a.pdf")
    expect(request.headers).toEqual({ "User-Agent": "node" })
  })
})
