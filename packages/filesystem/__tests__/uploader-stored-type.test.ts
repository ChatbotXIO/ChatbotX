import type { CopyObjectCommand } from "@aws-sdk/client-s3"
import { beforeEach, describe, expect, test, vi } from "vitest"

vi.stubEnv("S3_REGION", "us-east-1")
vi.stubEnv("S3_BUCKET", "bucket-1")
vi.stubEnv("S3_ENDPOINT", "http://storage.example.test")
vi.stubEnv("S3_ACCESS_KEY_ID", "key-id")
vi.stubEnv("S3_SECRET_ACCESS_KEY", "key-secret")

const { Uploader } = await import("../src/lib/uploader")

const signedHeaders = (url: string): string[] =>
  (new URL(url).searchParams.get("X-Amz-SignedHeaders") ?? "").split(";")

describe("Uploader.getPresignedUpload", () => {
  test("signs no content type without one", async () => {
    const url = await new Uploader().getPresignedUpload("a/b")

    expect(signedHeaders(url)).toEqual(["host"])
  })

  test("signs the content type it is given", async () => {
    const url = await new Uploader().getPresignedUpload("a/b", {
      contentType: "image/png",
    })

    expect(signedHeaders(url)).toEqual(["content-type", "host"])
  })
})

type Head = {
  ContentType?: string
  CacheControl?: string
  ContentDisposition?: string
  ContentEncoding?: string
  ContentLanguage?: string
  ETag?: string
  Expires?: Date
  Metadata?: Record<string, string>
}

const createUploader = (head: Head | Error) => {
  const uploader = new Uploader()
  const send = vi.fn((command: { constructor: { name: string } }) => {
    if (command.constructor.name !== "HeadObjectCommand") {
      return Promise.resolve({})
    }
    return head instanceof Error ? Promise.reject(head) : Promise.resolve(head)
  })
  vi.spyOn(uploader.client, "send").mockImplementation(send as never)
  return { uploader, send }
}

const commandNames = (send: ReturnType<typeof createUploader>["send"]) =>
  send.mock.calls.map(([command]) => command.constructor.name)

const sentCopy = (send: ReturnType<typeof createUploader>["send"]) =>
  (
    send.mock.calls
      .map(([command]) => command)
      .find(
        (command) => command.constructor.name === "CopyObjectCommand",
      ) as unknown as CopyObjectCommand
  ).input

describe("Uploader.copyObject", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("writes the headers it read from a source with a safe type", async () => {
    const { uploader, send } = createUploader({
      ContentType: "image/png",
      ContentDisposition: 'inline; filename="a.png"',
      ContentLanguage: "vi",
      Expires: new Date("2030-01-01T00:00:00Z"),
      Metadata: { owner: "1" },
      ETag: '"etag-1"',
    })

    await uploader.copyObject("a/src", "a/dst")

    expect(commandNames(send)).toEqual([
      "HeadObjectCommand",
      "CopyObjectCommand",
    ])
    expect(sentCopy(send)).toEqual({
      Bucket: "bucket-1",
      Key: "a/dst",
      CopySource: expect.any(String),
      CopySourceIfMatch: '"etag-1"',
      MetadataDirective: "REPLACE",
      ContentType: "image/png",
      ContentDisposition: 'inline; filename="a.png"',
      ContentLanguage: "vi",
      Expires: new Date("2030-01-01T00:00:00Z"),
      Metadata: { owner: "1" },
    })
  })

  test.each([
    ["html", "text/html"],
    ["svg", "image/svg+xml"],
  ])("stores a copy of %s as a plain download", async (_name, contentType) => {
    const { uploader, send } = createUploader({
      ContentType: contentType,
      CacheControl: "max-age=60",
      ContentEncoding: "gzip",
      ETag: '"etag-1"',
    })

    await uploader.copyObject("a/src", "a/dst")

    expect(sentCopy(send)).toMatchObject({
      MetadataDirective: "REPLACE",
      ContentType: "application/octet-stream",
      ContentDisposition: "attachment",
      CacheControl: "max-age=60",
      ContentEncoding: "gzip",
      CopySourceIfMatch: '"etag-1"',
    })
  })

  test("stores a copy of a source without a type as a plain download", async () => {
    const { uploader, send } = createUploader({ ETag: '"etag-1"' })

    await uploader.copyObject("a/src", "a/dst")

    expect(sentCopy(send)).toMatchObject({
      MetadataDirective: "REPLACE",
      ContentType: "application/octet-stream",
      ContentDisposition: "attachment",
    })
  })

  test("uses the ETag it was given instead of the one it read", async () => {
    const { uploader, send } = createUploader({
      ContentType: "text/html",
      ETag: '"read"',
    })

    await uploader.copyObject("a/src", "a/dst", { ifMatch: '"given"' })

    expect(sentCopy(send).CopySourceIfMatch).toBe('"given"')
  })

  test("the error of a missing source is passed on, and nothing is copied", async () => {
    const notFound = Object.assign(new Error("NotFound"), {
      name: "NotFound",
      $metadata: { httpStatusCode: 404 },
    })
    const { uploader, send } = createUploader(notFound)

    const failure = await uploader
      .copyObject("a/src", "a/dst", { ifMatch: '"etag-1"' })
      .catch((error: unknown) => error)

    expect(failure).toBe(notFound)
    expect(commandNames(send)).toEqual(["HeadObjectCommand"])
  })
})
