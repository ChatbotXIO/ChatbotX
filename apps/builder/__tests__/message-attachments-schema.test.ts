import { describe, expect, test } from "vitest"
import {
  createAttachmentUploadRequest,
  createAttachmentUploadResponse,
} from "@/features/messages/schema/attachment-upload"
import { createMessageRequest } from "@/features/messages/schema/mutation"

const parse = (body: Record<string, unknown>) =>
  createMessageRequest.safeParse(body)

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ uploadId: String(index + 1) }))

describe("createMessageRequest attachments", () => {
  test("a valid list with or without text keeps its order, uploads and library files mixed", () => {
    const attachments = [
      { uploadId: "1" },
      { mediaFileId: "2" },
      { uploadId: "3" },
    ]

    for (const body of [{ attachments }, { text: "hi", attachments }]) {
      const result = parse(body)
      expect(result.success).toBe(true)
      expect(result.data).toMatchObject({ attachments })
    }
  })

  test("takes ten items", () => {
    expect(parse({ attachments: items(10) }).success).toBe(true)
  })

  // The text-only branch would strip the list and send the text without its
  // files; the optional field on the common object refuses the whole message.
  test.each([
    ["an empty list", []],
    ["eleven items", items(11)],
    ["a malformed item", [{ uploadId: 5 }]],
    ["an item with no key", [{}]],
    ["an item with both keys", [{ uploadId: "1", mediaFileId: "2" }]],
    ["an item with an extra key", [{ uploadId: "1", path: "x" }]],
    ["a repeated uploadId", [{ uploadId: "1" }, { uploadId: "1" }]],
  ])("refuses the whole message for %s, with or without text", (_name, attachments) => {
    expect(parse({ text: "hi", attachments }).success).toBe(false)
    expect(parse({ attachments }).success).toBe(false)
  })

  test("refuses attachments next to another content field", () => {
    const attachments = [{ uploadId: "1" }]
    const others: Record<string, unknown>[] = [
      { mediaFileId: "9" },
      { mediaFileIds: ["9"] },
      {
        mediaFile: { path: "p", mimeType: "image/png", size: 1 },
      },
      { files: [new File(["x"], "a.png", { type: "image/png" })] },
      { flowId: "9" },
      { channelPost: { channelPostId: "9" } },
    ]
    for (const other of others) {
      expect(parse({ attachments, ...other }).success).toBe(false)
      expect(parse({ text: "hi", attachments, ...other }).success).toBe(false)
    }
  })

  // The attachments branches strip unnamed keys, so supplied text or content
  // they do not accept must fail them rather than be dropped.
  test("refuses text that is invalid, with or without other attachment-only content", () => {
    const attachments = [{ uploadId: "1" }]
    for (const text of ["x".repeat(1001), "", "   "]) {
      expect(parse({ text, attachments }).success).toBe(false)
    }
    expect(parse({ text: "hello", attachments }).success).toBe(true)
  })

  test("refuses valid text with attachments next to a flow or an invalid content field", () => {
    const attachments = [{ uploadId: "1" }]
    expect(parse({ text: "hello", flowId: "9", attachments }).success).toBe(
      false,
    )
    expect(
      parse({ text: "hello", mediaFileId: "abc", attachments }).success,
    ).toBe(false)
    expect(parse({ text: "hello", flowId: "9" }).success).toBe(true)
  })

  test("refuses attachments next to a valid products or channelPost body", () => {
    const products = {
      display: "products",
      body: "x",
      sections: [{ productIds: ["1"] }],
    }
    expect(parse({ attachments: [{ uploadId: "1" }], products }).success).toBe(
      false,
    )
  })

  test("refuses translate on a message with attachments", () => {
    expect(
      parse({ text: "hi", attachments: [{ uploadId: "1" }], translate: true })
        .success,
    ).toBe(false)
  })

  test("the old fields still parse unchanged", () => {
    expect(parse({ text: "hi" }).success).toBe(true)
    expect(parse({ text: "hi", mediaFileId: "1" }).success).toBe(true)
    expect(parse({ mediaFileIds: ["1", "2"] }).success).toBe(true)
    expect(parse({ flowId: "1" }).success).toBe(true)
    expect(
      parse({
        mediaFile: { path: "p", mimeType: "image/png", size: 1 },
      }).success,
    ).toBe(true)
  })

  test("a message with nothing to send is still refused", () => {
    expect(parse({}).success).toBe(false)
  })
})

describe("createAttachmentUpload schemas", () => {
  const request = { fileName: "a.pdf", mimeType: "application/pdf", size: 1 }

  test("takes sizes from one byte to exactly 50 MB", () => {
    expect(createAttachmentUploadRequest.safeParse(request).success).toBe(true)
    expect(
      createAttachmentUploadRequest.safeParse({
        ...request,
        size: 50 * 1024 * 1024,
      }).success,
    ).toBe(true)
  })

  test.each([0, 50 * 1024 * 1024 + 1, 1.5])("refuses a size of %s", (size) => {
    expect(
      createAttachmentUploadRequest.safeParse({ ...request, size }).success,
    ).toBe(false)
  })

  test("the response names the registered content type and the limit", () => {
    expect(
      createAttachmentUploadResponse.safeParse({
        uploadId: "1",
        uploadUrl: "https://s3.test/x",
        contentType: "image/jpeg",
        expiresAt: new Date().toISOString(),
        maxBytes: 50 * 1024 * 1024,
      }).success,
    ).toBe(true)
  })
})
