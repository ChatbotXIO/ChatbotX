import type { Context } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ storeIncomingImage: vi.fn() }))

vi.mock("@chatbotx.io/utils/store-incoming-image", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/store-incoming-image")
  >()),
  storeIncomingImage: mocks.storeIncomingImage,
}))

const { getMessageAttachmentEntity } = await import("../src/api/message")

const IMAGE_URL = "https://zimg.example.vn/slow-photo.jpg"
const IMAGE_BYTES = new Uint8Array([137, 80, 78, 71])

const ctx = {
  storagePrefix: "workspace-1",
  mediaStoragePrefix: "public/zalo/ws-1/int-1/2026/10/06",
  uploader: { putObject: vi.fn() },
  auth: { tokens: { accessToken: "oa-token" } },
} as unknown as Context<never>

const stored = {
  originPath: "ignored",
  mimeType: "image/jpeg",
  size: 4,
  width: 800,
  height: 600,
  optimized: true,
}

describe("zalo attachment — empty CDN body", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.storeIncomingImage.mockResolvedValue(stored)
  })

  test("retries when the first response body is empty and stores the photo", async () => {
    let calls = 0
    server.use(
      http.get(IMAGE_URL, () => {
        calls += 1
        const body = calls === 1 ? new Uint8Array() : IMAGE_BYTES
        return new HttpResponse(body, {
          headers: { "content-type": "image/jpeg" },
        })
      }),
    )

    const attachment = await getMessageAttachmentEntity({
      ctx,
      attachment: { type: "image", payload: { url: IMAGE_URL } } as never,
    })

    expect(calls).toBe(2)
    expect(mocks.storeIncomingImage).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: expect.any(ArrayBuffer) }),
    )
    expect(attachment).toMatchObject({ fileType: "image", size: 4 })
  }, 10_000)

  test("throws instead of storing an empty file when the body stays empty", async () => {
    server.use(
      http.get(
        IMAGE_URL,
        () =>
          new HttpResponse(new Uint8Array(), {
            headers: { "content-type": "image/jpeg" },
          }),
      ),
    )

    await expect(
      getMessageAttachmentEntity({
        ctx,
        attachment: { type: "image", payload: { url: IMAGE_URL } } as never,
      }),
    ).rejects.toThrow()

    expect(mocks.storeIncomingImage).not.toHaveBeenCalled()
  }, 10_000)
})
