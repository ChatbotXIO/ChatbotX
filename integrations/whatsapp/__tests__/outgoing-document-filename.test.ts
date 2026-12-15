import { describe, expect, test } from "vitest"
import { whatsappDocumentMessage } from "../src/handlers/message/outgoing-message/document-message"

describe("whatsappDocumentMessage", () => {
  test("sends the stored file name so WhatsApp does not show Untitled", () => {
    const document = whatsappDocumentMessage({
      url: "https://x.test/files/a",
      name: "Test.pdf",
    })

    expect(document.filename).toBe("Test.pdf")
    expect(document.link).toBe("https://x.test/files/a")
  })

  test("omits a blank name", () => {
    const document = whatsappDocumentMessage({
      url: "https://x.test/files/a",
      name: "  ",
    })

    expect(document.filename).toBeUndefined()
  })
})
