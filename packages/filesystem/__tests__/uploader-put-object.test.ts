import type { PutObjectCommand } from "@aws-sdk/client-s3"
import { describe, expect, test, vi } from "vitest"

vi.stubEnv("S3_REGION", "us-east-1")
vi.stubEnv("S3_BUCKET", "bucket-1")

const { Uploader } = await import("../src/lib/uploader")

const createUploader = () => {
  const uploader = new Uploader()
  const send = vi.fn(async () => ({}))
  vi.spyOn(uploader.client, "send").mockImplementation(send as never)
  return { uploader, send }
}

const sentInput = (send: ReturnType<typeof createUploader>["send"]) =>
  (send.mock.calls[0] as unknown as [PutObjectCommand])[0].input

const body = Buffer.from("bytes")

describe("Uploader.putObject parameters for ordinary types", () => {
  test.each([
    ["image/jpg", "image/jpeg"],
    ["text/csv; charset=utf-8", "text/csv; charset=utf-8"],
    [
      'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
      'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
    ],
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  ])("stores %s as %s with nothing else added", async (declared, stored) => {
    const { uploader, send } = createUploader()

    await uploader.putObject("a/b", body, {
      ACL: "public-read",
      ContentLength: 5,
      ContentType: declared,
    })

    expect(sentInput(send)).toStrictEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Body: body,
      ACL: "public-read",
      ContentLength: 5,
      ContentType: stored,
    })
  })

  test("keeps a disposition the caller gives", async () => {
    const { uploader, send } = createUploader()

    await uploader.putObject("a/b", body, {
      ContentType: "application/pdf",
      ContentDisposition: 'inline; filename="a.pdf"',
    })

    expect(sentInput(send)).toStrictEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Body: body,
      ContentType: "application/pdf",
      ContentDisposition: 'inline; filename="a.pdf"',
    })
  })
})

describe("Uploader.putObject parameters for types a browser renders as a page", () => {
  test.each([
    "text/html",
    "",
  ])("stores %j as a plain download", async (declared) => {
    const { uploader, send } = createUploader()

    await uploader.putObject("a/b", body, {
      ACL: "public-read",
      ContentLength: 5,
      ContentType: declared,
    })

    expect(sentInput(send)).toStrictEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Body: body,
      ACL: "public-read",
      ContentLength: 5,
      ContentType: "application/octet-stream",
      ContentDisposition: "attachment",
    })
  })

  test.each([
    ["no options", undefined],
    ["no type", { ACL: "public-read" as const }],
  ])("stores an object with %s as a plain download", async (_name, options) => {
    const { uploader, send } = createUploader()

    await uploader.putObject("a/b", body, options)

    expect(sentInput(send)).toMatchObject({
      ContentType: "application/octet-stream",
      ContentDisposition: "attachment",
    })
  })

  test("keeps a disposition the caller gives", async () => {
    const { uploader, send } = createUploader()

    await uploader.putObject("a/b", body, {
      ContentType: "text/html",
      ContentDisposition: 'attachment; filename="page.html"',
    })

    expect(sentInput(send)).toMatchObject({
      ContentType: "application/octet-stream",
      ContentDisposition: 'attachment; filename="page.html"',
    })
  })
})
