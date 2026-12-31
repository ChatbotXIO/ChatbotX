import type { Context } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ storeIncomingImage: vi.fn() }))

vi.mock("@chatbotx.io/utils/store-incoming-image", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/store-incoming-image")
  >()),
  storeIncomingImage: mocks.storeIncomingImage,
}))

// A host outside Zalo goes through the checked download: it is public here and
// its pinned request is served by msw, which only sees the global `fetch`.
vi.mock("@chatbotx.io/utils/net/ssrf-guard", () => ({
  checkSsrfSafety: async () => ({
    unsafe: false,
    resolvedIps: ["93.184.216.34"],
  }),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: (input: {
    headers?: Record<string, string>
    signal?: AbortSignal
    url: string
  }) =>
    globalThis.fetch(input.url, {
      headers: input.headers,
      redirect: "manual",
      signal: input.signal,
    }),
}))

const { getMessageAttachmentEntity, EMPTY_ATTACHMENT_RETRY_DELAYS_MS } =
  await import("../src/api/message")
const { ZALO_ATTACHMENT_DOMAINS } = await import("../src/lib/download")
const { isUrlOnHosts } = await import("@chatbotx.io/utils/live-media")

const PHOTO_URL = "https://photo-stal-1.zdn.vn/photo.jpg"
const THUMBNAIL_URL = "https://photo-stal-1.zdn.vn/thumb.jpg"
const PHOTO_BYTES = new Uint8Array([1, 2, 3, 4])
const THUMBNAIL_BYTES = new Uint8Array([9, 9])

const ctx = {
  storagePrefix: "workspace-1",
  mediaStoragePrefix: "public/zalo/ws-1/int-1/2026/12/09",
  uploader: { putObject: vi.fn() },
  auth: { tokens: { accessToken: "oa-token" } },
} as unknown as Context<never>

const imageResponse = (bytes: Uint8Array) =>
  new HttpResponse(bytes, { headers: { "content-type": "image/jpeg" } })

/** Serves an empty body for the first `emptyTimes` requests, then the photo. */
const servePhotoAfterEmptyResponses = (emptyTimes: number) => {
  let requests = 0
  server.use(
    http.get(PHOTO_URL, () => {
      requests += 1
      return imageResponse(
        requests <= emptyTimes ? new Uint8Array() : PHOTO_BYTES,
      )
    }),
  )
  return () => requests
}

const serveThumbnail = (bytes: Uint8Array) => {
  let requests = 0
  server.use(
    http.get(THUMBNAIL_URL, () => {
      requests += 1
      return imageResponse(bytes)
    }),
  )
  return () => requests
}

const storedBytes = () =>
  new Uint8Array(mocks.storeIncomingImage.mock.calls[0]?.[0].bytes)

const downloadPhoto = async (payload: { url: string; thumbnail?: string }) => {
  const pending = getMessageAttachmentEntity({
    ctx,
    attachment: { type: "image", payload } as never,
  })
  // Settle the promise before the timers run so a rejection is not reported
  // as unhandled while the retries are still waiting.
  const settled = pending.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  await vi.runAllTimersAsync()
  return settled
}

describe("zalo attachment — empty download body (#1903)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mocks.storeIncomingImage.mockImplementation(
      async ({ key, bytes }: { key: string; bytes: ArrayBuffer }) => ({
        originPath: key,
        mimeType: "image/jpeg",
        size: bytes.byteLength,
        optimized: false,
      }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("a photo served at once is downloaded with a single request", async () => {
    const photoRequests = servePhotoAfterEmptyResponses(0)

    const result = await downloadPhoto({ url: PHOTO_URL })

    expect(result).toHaveProperty("value.size", PHOTO_BYTES.length)
    expect(photoRequests()).toBe(1)
    expect(storedBytes()).toEqual(PHOTO_BYTES)
  })

  test("an empty body is retried until the photo arrives", async () => {
    const photoRequests = servePhotoAfterEmptyResponses(
      EMPTY_ATTACHMENT_RETRY_DELAYS_MS.length,
    )

    const result = await downloadPhoto({ url: PHOTO_URL })

    expect(result).toHaveProperty("value.size", PHOTO_BYTES.length)
    expect(photoRequests()).toBe(EMPTY_ATTACHMENT_RETRY_DELAYS_MS.length + 1)
    expect(storedBytes()).toEqual(PHOTO_BYTES)
  })

  test("a photo that stays empty falls back to its thumbnail", async () => {
    servePhotoAfterEmptyResponses(Number.POSITIVE_INFINITY)
    const thumbnailRequests = serveThumbnail(THUMBNAIL_BYTES)

    const result = await downloadPhoto({
      url: PHOTO_URL,
      thumbnail: THUMBNAIL_URL,
    })

    expect(result).toHaveProperty("value.size", THUMBNAIL_BYTES.length)
    expect(thumbnailRequests()).toBe(1)
    expect(storedBytes()).toEqual(THUMBNAIL_BYTES)
  })

  test("nothing is stored when the photo and its thumbnail stay empty", async () => {
    servePhotoAfterEmptyResponses(Number.POSITIVE_INFINITY)
    serveThumbnail(new Uint8Array())

    const result = await downloadPhoto({
      url: PHOTO_URL,
      thumbnail: THUMBNAIL_URL,
    })

    expect(result).toHaveProperty("error")
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })

  test("the access token is sent to a Zalo CDN host", async () => {
    let authorization: string | null = null
    server.use(
      http.get(PHOTO_URL, ({ request }) => {
        authorization = request.headers.get("authorization")
        return imageResponse(PHOTO_BYTES)
      }),
    )

    await downloadPhoto({ url: PHOTO_URL })

    expect(authorization).toBe("Bearer oa-token")
  })

  test("the access token is never sent to a host outside Zalo", async () => {
    const foreignThumbnailUrl = "https://attacker.example.com/thumb.jpg"
    servePhotoAfterEmptyResponses(Number.POSITIVE_INFINITY)
    let authorization: string | null = "unset"
    server.use(
      http.get(foreignThumbnailUrl, ({ request }) => {
        authorization = request.headers.get("authorization")
        return imageResponse(THUMBNAIL_BYTES)
      }),
    )

    await downloadPhoto({ url: PHOTO_URL, thumbnail: foreignThumbnailUrl })

    expect(authorization).toBeNull()
  })

  test.each([
    ["https://photo-stal-1.zdn.vn/a.jpg", true],
    ["https://s120-ava-talk.zadn.vn/a.jpg", true],
    ["https://cdn.zalo.me/a.jpg", true],
    ["https://zalo.me/a.jpg", true],
    ["http://photo-stal-1.zdn.vn/a.jpg", false],
    ["https://zdn.vn.attacker.com/a.jpg", false],
    ["https://evilzdn.vn/a.jpg", false],
    ["https://attacker.com/zdn.vn/a.jpg", false],
    ["not a url", false],
  ])("Zalo attachment host %s is %s", (url, expected) => {
    expect(isUrlOnHosts(url, ZALO_ATTACHMENT_DOMAINS)).toBe(expected)
  })

  test("a video's thumbnail is never stored in place of the video", async () => {
    servePhotoAfterEmptyResponses(Number.POSITIVE_INFINITY)
    const thumbnailRequests = serveThumbnail(THUMBNAIL_BYTES)

    const pending = getMessageAttachmentEntity({
      ctx,
      attachment: {
        type: "video",
        payload: { url: PHOTO_URL, thumbnail: THUMBNAIL_URL },
      } as never,
    }).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    await vi.runAllTimersAsync()

    expect(await pending).toHaveProperty("error")
    expect(thumbnailRequests()).toBe(0)
    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  })
})
