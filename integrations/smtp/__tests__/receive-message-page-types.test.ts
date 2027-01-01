import { beforeEach, describe, expect, test, vi } from "vitest"
import { receiveMessage } from "../src/handlers/message/receive-message"

// The real storeIncomingImage and toStoredMediaFields run here; only the
// storage write is replaced.
const putObject = vi.fn(async (_key: string) => undefined)

const ctx = {
  storagePrefix: "ws/1",
  uploader: { putObject },
  auth: {},
  integrationDetail: { fromAddress: "Support <support@acme.test>" },
} as never

const mailWithAttachment = (attachment: {
  contentType: string
  fileName: string
  content: string
}) => ({
  raw: Buffer.from(
    [
      "From: Jane Doe <jane@example.com>",
      "To: support@acme.test",
      "Subject: Invoice",
      "Message-ID: <invoice@example.com>",
      'Content-Type: multipart/mixed; boundary="B"',
      "",
      "--B",
      "Content-Type: text/plain",
      "",
      "Invoice attached",
      "--B",
      `Content-Type: ${attachment.contentType}; name="${attachment.fileName}"`,
      `Content-Disposition: attachment; filename="${attachment.fileName}"`,
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(attachment.content).toString("base64"),
      "--B--",
      "",
    ].join("\r\n"),
  ).toString("base64"),
})

const receiveAttachment = async (attachment: {
  contentType: string
  fileName: string
  content: string
}) => {
  const result = await receiveMessage({
    ctx,
    data: {
      integrationType: "smtp",
      integrationIdentifier: "inbox-1",
      payload: mailWithAttachment(attachment),
    },
  } as never)
  return result?.message?.attachments?.[0]
}

beforeEach(() => {
  putObject.mockClear()
})

const SVG_KEY = /\.svg$/
const XML_KEY = /\.xml$/

describe("receiveMessage attachments of a type a browser renders as a page", () => {
  test("keeps an SVG invoice as a plain file with its name and size", async () => {
    const content = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'

    const attachment = await receiveAttachment({
      contentType: "image/svg+xml",
      fileName: "invoice.svg",
      content,
    })

    expect(attachment).toMatchObject({
      name: "invoice.svg",
      fileType: "file",
      mimeType: "application/octet-stream",
      size: content.length,
      originPath: expect.stringMatching(SVG_KEY),
    })
    expect(putObject.mock.calls[0]?.[0]).toBe(attachment?.originPath)
  })

  test("keeps an XML invoice with its declared type and gives its key an extension", async () => {
    const attachment = await receiveAttachment({
      contentType: "application/xml",
      fileName: "invoice.xml",
      content: "<invoice/>",
    })

    expect(attachment).toMatchObject({
      name: "invoice.xml",
      fileType: "file",
      mimeType: "application/xml",
      originPath: expect.stringMatching(XML_KEY),
    })
  })
})
