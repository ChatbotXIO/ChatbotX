import { describe, expect, it, vi } from "vitest"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "../src/store-incoming-image"

vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: vi.fn(), error: vi.fn() }),
}))

const TEXT = Buffer.from("<p>hello</p>")

const createUploader = () => {
  const putObject = vi.fn().mockResolvedValue(undefined)
  return { uploader: { putObject }, putObject }
}

const store = async (input: { key: string; mimeType: string }) => {
  const { uploader, putObject } = createUploader()
  const stored = await storeIncomingImage({
    uploader,
    key: input.key,
    bytes: TEXT,
    mimeType: input.mimeType,
    profile: "original",
    acl: "public-read",
  })
  return { stored, putObject }
}

describe("storeIncomingImage keys for types a browser renders as a page", () => {
  it.each([
    ["image/svg+xml", "ws/a", "ws/a.svg"],
    ["image/png", "ws/a", "ws/a"],
  ])("stores %s at %s as %s", async (mimeType, key, expected) => {
    const { stored, putObject } = await store({ key, mimeType })

    expect(stored.originPath).toBe(expected)
    expect(putObject.mock.calls[0]?.[0]).toBe(expected)
  })

  it("writes the declared type, so the storage layer decides how to serve it", async () => {
    const { stored, putObject } = await store({
      key: "ws/a",
      mimeType: "application/xml",
    })

    expect(stored.mimeType).toBe("application/xml")
    expect(putObject.mock.calls[0]?.[2]).toMatchObject({
      ContentType: "application/xml",
      ContentLength: TEXT.length,
    })
  })
})

describe("toStoredMediaFields", () => {
  const stored = (mimeType: string) => ({
    originPath: "ws/a",
    mimeType,
    size: 12,
    optimized: false as const,
  })

  it("returns an SVG as a plain file, without the dimensions it was given", () => {
    expect(
      toStoredMediaFields({
        ...stored("image/svg+xml"),
        width: 10,
        height: 10,
      }),
    ).toStrictEqual({
      originPath: "ws/a",
      mimeType: "application/octet-stream",
      fileType: "file",
      size: 12,
    })
  })

  it.each([
    "application/xml",
    "image/png",
  ])("keeps %s as it was, with no fileType key", (mimeType) => {
    const fields = toStoredMediaFields(stored(mimeType))

    expect(fields.mimeType).toBe(mimeType)
    expect("fileType" in fields).toBe(false)
  })
})
