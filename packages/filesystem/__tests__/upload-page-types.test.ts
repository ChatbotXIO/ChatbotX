import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mockPutObject = vi.fn(async (_key: string) => undefined)

vi.mock("../src/lib/uploader", () => ({
  uploader: { putObject: mockPutObject },
}))

vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}))

const { uploadFile, uploadFileFromUrl, uploadMultipleFiles } = await import(
  "../src/lib/upload"
)

// A 1x1 PNG, so its dimensions can be read.
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
)
const SVG_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"></svg>',
)
const TEXT_BYTES = new TextEncoder().encode("<p>hello</p>")

const SVG_KEY_PATTERN = /^prefix\/[^/.]+\.svg$/
const PLAIN_KEY_PATTERN = /^prefix\/[^/.]+$/

const DOWNLOAD = { mimeType: "application/octet-stream", fileType: "file" }

const originalFetch = globalThis.fetch

beforeEach(() => {
  mockPutObject.mockClear()
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("uploadFile", () => {
  test("returns an SVG as a plain file, without dimensions, under the key it is given", async () => {
    const file = new File([SVG_BYTES], "logo.svg", { type: "image/svg+xml" })

    const result = await uploadFile(file, "a/logo")

    expect(result).toStrictEqual({
      name: "logo.svg",
      originPath: "a/logo",
      size: SVG_BYTES.byteLength,
      ...DOWNLOAD,
    })
    expect(mockPutObject.mock.calls[0]?.[0]).toBe("a/logo")
  })

  test("keeps the declared type of HTML in what it returns", async () => {
    const result = await uploadFile(
      new File([TEXT_BYTES], "page.html", { type: "text/html" }),
      "a/page",
    )

    expect(result).toMatchObject({ mimeType: "text/html", fileType: "file" })
  })

  test("returns a PNG as an image with its dimensions", async () => {
    const file = new File([PNG_BYTES], "pixel.png", { type: "image/png" })

    const result = await uploadFile(file, "a/pixel")

    expect(result).toMatchObject({
      mimeType: "image/png",
      fileType: "image",
      width: 1,
      height: 1,
    })
  })
})

describe("uploadMultipleFiles", () => {
  test.each([
    ["image/svg+xml", SVG_KEY_PATTERN],
    ["application/pdf", PLAIN_KEY_PATTERN],
  ])("names the key of a %s file", async (type, pattern) => {
    const file = new File([TEXT_BYTES], "upload", { type })

    const [result] = await uploadMultipleFiles([file], "prefix")

    expect(result?.originPath).toMatch(pattern)
    expect(mockPutObject.mock.calls[0]?.[0]).toBe(result?.originPath)
  })
})

describe("uploadFileFromUrl", () => {
  const respond = (body: Uint8Array, contentType: string) => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(body, { headers: { "content-type": contentType } }),
    ) as unknown as typeof fetch
  }
  const download = (
    url: string,
    path: string,
    validateResponse?: Parameters<typeof uploadFileFromUrl>[6],
  ) =>
    uploadFileFromUrl(
      url,
      path,
      "public-read",
      undefined,
      async () => undefined,
      undefined,
      validateResponse,
    )

  test("returns an SVG as a plain file and keeps its name and size", async () => {
    respond(SVG_BYTES, "image/svg+xml")

    const result = await download("https://cdn.example.com/a/logo.svg", "a/x")

    expect(result).toStrictEqual({
      name: "logo.svg",
      originPath: "a/x",
      size: SVG_BYTES.byteLength,
      ...DOWNLOAD,
    })
  })

  test("returns an SVG chosen by validateResponse as a plain file", async () => {
    respond(SVG_BYTES, "application/octet-stream")

    const result = await download(
      "https://cdn.example.com/a/blob",
      "a/x",
      () => ({ mimeType: "image/svg+xml", name: "chosen.svg" }),
    )

    expect(result).toMatchObject({ name: "chosen.svg", ...DOWNLOAD })
  })

  test("keeps the declared type of HTML", async () => {
    respond(TEXT_BYTES, "text/html; charset=utf-8")

    const result = await download("https://cdn.example.com/a/page", "a/x")

    expect(result).toMatchObject({ mimeType: "text/html", fileType: "file" })
  })
})
