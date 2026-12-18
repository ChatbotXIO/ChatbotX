import { Readable } from "node:stream"
import type { GetObjectCommand } from "@aws-sdk/client-s3"
import { beforeEach, describe, expect, test, vi } from "vitest"

vi.stubEnv("S3_REGION", "us-east-1")
vi.stubEnv("S3_BUCKET", "bucket-1")

const { Uploader } = await import("../src/lib/uploader")

const BODY = Readable.from(["a"])

const createUploader = () => {
  const uploader = new Uploader()
  const send = vi.fn(async () => ({ Body: BODY, ContentLength: 1 }))
  vi.spyOn(uploader.client, "send").mockImplementation(send as never)
  return { uploader, send }
}

const sentInput = (send: ReturnType<typeof createUploader>["send"]) =>
  (send.mock.calls[0] as unknown as [GetObjectCommand])[0].input

describe("Uploader.getObjectStream", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("reads the object unconditionally by default", async () => {
    const { uploader, send } = createUploader()

    await uploader.getObjectStream("a/b")

    expect(sentInput(send)).toEqual({ Bucket: "bucket-1", Key: "a/b" })
  })

  test("sends the ETag as IfMatch so a replaced object is never read", async () => {
    const { uploader, send } = createUploader()

    await uploader.getObjectStream("a/b", { ifMatch: '"etag-1"' })

    expect(sentInput(send)).toEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      IfMatch: '"etag-1"',
    })
  })

  test("lets S3's precondition failure through", async () => {
    const { uploader, send } = createUploader()
    const failure = Object.assign(new Error("PreconditionFailed"), {
      name: "PreconditionFailed",
    })
    send.mockRejectedValueOnce(failure)

    await expect(
      uploader.getObjectStream("a/b", { ifMatch: '"old"' }),
    ).rejects.toBe(failure)
  })
})

describe("Uploader.getObjectHead", () => {
  const createHeadUploader = () => {
    const uploader = new Uploader()
    const send = vi.fn(async () => ({
      Body: { transformToByteArray: async () => new Uint8Array([1]) },
    }))
    vi.spyOn(uploader.client, "send").mockImplementation(send as never)
    return { uploader, send }
  }

  test("reads a range, and only while the ETag still matches when given", async () => {
    const { uploader, send } = createHeadUploader()

    await uploader.getObjectHead("a/b", 16, { ifMatch: '"etag-1"' })

    expect(sentInput(send)).toEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Range: "bytes=0-15",
      IfMatch: '"etag-1"',
    })
  })

  test("is unconditional without an ETag", async () => {
    const { uploader, send } = createHeadUploader()

    await uploader.getObjectHead("a/b", 16)

    expect(sentInput(send)).toEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Range: "bytes=0-15",
    })
  })
})
