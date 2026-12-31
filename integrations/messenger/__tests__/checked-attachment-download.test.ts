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
const { getMessageAttachmentEntity } = await import("../src/apis/attachment")

const PUBLIC_IP = "93.184.216.34"
const CDN_URL = "https://scontent.xx.fbcdn.net/photo.jpg"
const UNKNOWN_URL = "https://files.example/photo.jpg"
const BYTES = new Uint8Array([1, 2, 3, 4])
const PAGE_TOKEN = "page-token"

const ctx = {
  storagePrefix: "workspace-1",
  mediaStoragePrefix: "public/messenger/ws-1/int-1/2026/12/09",
  uploader: { putObject: vi.fn() },
  auth: { tokens: { accessToken: PAGE_TOKEN } },
} as unknown as Context<never>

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

const download = (url: string, extra: { requireMedia?: boolean } = {}) =>
  getMessageAttachmentEntity({
    ctx,
    attachment: { type: "image", payload: { url } } as never,
    ...extra,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockImplementation(
    async () =>
      new Response(BYTES, { headers: { "content-type": "image/jpeg" } }),
  )
  mocks.storeIncomingImage.mockImplementation(
    async ({ key, bytes }: { key: string; bytes: ArrayBuffer }) => ({
      originPath: key,
      mimeType: "image/jpeg",
      size: bytes.byteLength,
      optimized: false,
    }),
  )
})

describe("messenger incoming attachment — checked download", () => {
  test.each([
    "http://127.0.0.1/a.jpg",
    "http://169.254.169.254/latest",
    "http://10.0.0.8/a.jpg",
    "http://[::1]/a.jpg",
  ])("refuses %s and stores nothing", async (url) => {
    await expect(download(url)).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })

  test("downloads an unknown public host without the page token", async () => {
    await download(UNKNOWN_URL)

    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.headers).toEqual({ "User-Agent": "node" })
    expect(mocks.storeIncomingImage).toHaveBeenCalledTimes(1)
  })

  test("sends the page token to Meta's own CDN, requested directly", async () => {
    const seen = serveCdn()

    await download(CDN_URL)

    expect(seen).toEqual([
      { authorization: `Bearer ${PAGE_TOKEN}`, userAgent: "node" },
    ])
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("downloads from Meta's own CDN while the DNS lookup fails", async () => {
    mocks.check.mockResolvedValue({ unsafe: true, reason: "lookupFailed" })
    serveCdn()

    await download(CDN_URL)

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

    await expect(download(CDN_URL)).rejects.toThrow()

    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("does not send the page token on a redirect from the CDN to another host", async () => {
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

    await download(CDN_URL)

    const [request] = mocks.pinnedGet.mock.calls[0] ?? []
    expect(request.headers).not.toHaveProperty("Authorization")
  })

  test("keeps the error for a non-OK answer", async () => {
    mocks.pinnedGet.mockResolvedValue(
      new Response("no", { status: 403, statusText: "Forbidden" }),
    )

    await expect(download(UNKNOWN_URL)).rejects.toThrow(
      "Failed to download attachment (status 403 Forbidden)",
    )
  })

  test("keeps rejecting a response that is not an image or a video when media is required", async () => {
    mocks.pinnedGet.mockResolvedValue(
      new Response("<html>", { headers: { "content-type": "text/html" } }),
    )

    await expect(download(UNKNOWN_URL, { requireMedia: true })).rejects.toThrow(
      "Attachment is not an image or video",
    )
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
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

    await expect(download(UNKNOWN_URL)).rejects.toThrow()

    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })
})
