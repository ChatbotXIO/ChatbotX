import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  putObject: vi.fn(),
  mimeType: { current: "image/svg+xml" },
}))

vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: vi.fn(), error: vi.fn() }),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/client", () => ({
  getWhatsappClient: vi.fn(() => ({
    retrieveMedia: vi.fn(async () => ({
      url: "https://cdn.example.com/media",
      mime_type: mocks.mimeType.current,
    })),
  })),
}))

const RECEIVED = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")
vi.mock("cross-fetch", () => ({
  default: vi.fn(async () => ({
    ok: true,
    body: {},
    headers: { get: () => null },
    arrayBuffer: async () => new Uint8Array(RECEIVED).buffer,
  })),
}))

const { receiveMessage } = await import(
  "../src/handlers/message/incomming-message"
)

const receive = async (message: Record<string, unknown>) => {
  const result = await receiveMessage({
    ctx: {
      auth: { tokens: { accessToken: "test-token" } },
      storagePrefix: "workspace-1",
      mediaStoragePrefix: "public/whatsapp/ws-1/int-1/2026/10/06",
      uploader: { putObject: mocks.putObject },
    },
    data: {
      integrationType: "whatsapp",
      integrationIdentifier: "inbox-1",
      payload: {
        phoneID: "phone-1",
        from: "84900000001",
        name: "Alice",
        message: { id: "wamid.test-1", ...message },
      },
    },
  } as never)
  return result.message?.attachments?.[0]
}

const SVG_KEY = /\.svg$/
const HTML_KEY = /\.html$/

describe("WhatsApp media of a type a browser renders as a page", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("an SVG sent as a document ends up as a plain file", async () => {
    mocks.mimeType.current = "image/svg+xml"

    const attachment = await receive({
      type: "document",
      document: {
        id: "media-1",
        mime_type: "image/svg+xml",
        filename: "logo.svg",
      },
    })

    expect(attachment).toMatchObject({
      fileType: "file",
      mimeType: "application/octet-stream",
      name: "logo.svg",
      originPath: expect.stringMatching(SVG_KEY),
    })
    expect(mocks.putObject.mock.calls[0]?.[0]).toBe(attachment?.originPath)
  })

  test("an SVG sent as a photo ends up as a plain file, not a photo", async () => {
    mocks.mimeType.current = "image/svg+xml"

    const attachment = await receive({
      type: "image",
      image: { id: "media-2", mime_type: "image/svg+xml" },
    })

    expect(attachment).toMatchObject({
      fileType: "file",
      mimeType: "application/octet-stream",
    })
  })

  test("an HTML document keeps its declared type", async () => {
    mocks.mimeType.current = "text/html"

    const attachment = await receive({
      type: "document",
      document: {
        id: "media-3",
        mime_type: "text/html",
        filename: "page.html",
      },
    })

    expect(attachment).toMatchObject({
      fileType: "file",
      mimeType: "text/html",
      originPath: expect.stringMatching(HTML_KEY),
    })
  })
})
