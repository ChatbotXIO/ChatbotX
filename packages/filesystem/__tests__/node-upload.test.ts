import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  Upload: vi.fn(),
}))

vi.mock("@aws-sdk/lib-storage", () => ({
  Upload: class {
    constructor(options: unknown) {
      mocks.Upload(options)
    }
    done() {
      return Promise.resolve({})
    }
  },
}))

vi.mock("../src/lib/uploader", () => ({
  uploader: { client: { name: "client" }, bucketName: "bucket-1" },
}))

const { createUpload } = await import("../src/lib/node-upload")

const sentParams = () => mocks.Upload.mock.calls[0]?.[0].params

beforeEach(() => {
  mocks.Upload.mockClear()
})

describe("createUpload parameters for ordinary types", () => {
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
    const { stream, done } = createUpload("a/b", { contentType: declared })
    stream.end()
    await done

    expect(mocks.Upload.mock.calls[0]?.[0].client).toEqual({ name: "client" })
    expect(sentParams()).toStrictEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Body: stream,
      ContentType: stored,
    })
  })
})

describe("createUpload parameters for types a browser renders as a page", () => {
  test.each([
    ["text/html", { contentType: "text/html" }],
    ["an empty type", { contentType: "" }],
    ["no type", {}],
    ["no options", undefined],
  ])("stores %s as a plain download", async (_name, options) => {
    const { stream, done } = createUpload("a/b", options)
    stream.end()
    await done

    expect(sentParams()).toStrictEqual({
      Bucket: "bucket-1",
      Key: "a/b",
      Body: stream,
      ContentType: "application/octet-stream",
      ContentDisposition: "attachment",
    })
  })
})
