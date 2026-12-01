import type { Context } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  receiveMessage,
  toIncomingMessage,
} from "../src/handlers/message/incoming-message"
import type {
  ZaloPersonalAuthValue,
  ZaloPersonalMessagePayload,
} from "../src/schema"

const guardedGet = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business/net/guarded-get", () => ({
  guardedGet,
  readCapped: async (response: Response) =>
    Buffer.from(await response.arrayBuffer()),
  baseContentType: (value: string | null) =>
    (value ?? "").split(";")[0].trim().toLowerCase(),
}))

const answer = (contentType: string, status = 200) => ({
  finalUrl: "https://photo.zdn.vn/hd.jpg",
  response: new Response(new Uint8Array(4), {
    status,
    headers: { "content-type": contentType },
  }),
})

const storeIncomingImage = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/utils/store-incoming-image", () => ({
  storeIncomingImage,
  toStoredMediaFields: (stored: Record<string, unknown>) => ({
    originPath: stored.originPath,
    mimeType: stored.mimeType,
    size: stored.size,
  }),
}))

const ctx = {
  storagePrefix: "workspace/1",
  uploader: { putObject: vi.fn() },
  auth: {} as ZaloPersonalAuthValue,
  platform: {} as Context<ZaloPersonalAuthValue>["platform"],
} as Context<ZaloPersonalAuthValue>

const payload = (
  overrides: Partial<ZaloPersonalMessagePayload>,
): ZaloPersonalMessagePayload => ({
  kind: "message",
  msgId: "m-1",
  cliMsgId: "c-1",
  threadId: "contact-uid",
  fromSelf: false,
  senderName: "Lan",
  ts: 1_700_000_000_000,
  msgType: "webchat",
  content: "xin chào",
  ...overrides,
})

beforeEach(() => {
  guardedGet.mockReset()
  storeIncomingImage.mockReset()
})

describe("receiveMessage", () => {
  it("turns a contact's text into an incoming message from that contact", async () => {
    const result = await receiveMessage({
      ctx,
      data: {
        integrationType: "zaloPersonal",
        integrationIdentifier: "owner",
        payload: payload({}),
      },
    })
    expect(result?.contact).toEqual({
      sourceId: "contact-uid",
      firstName: "Lan",
    })
    expect(result?.message).toMatchObject({
      sourceId: "m-1",
      messageType: "incoming",
      text: "xin chào",
    })
    expect(result?.occurredAt).toEqual(new Date(1_700_000_000_000))
  })

  it("marks the owner's own message outgoing and never names the contact after the owner", async () => {
    const result = await receiveMessage({
      ctx,
      data: {
        integrationType: "zaloPersonal",
        integrationIdentifier: "owner",
        payload: payload({ fromSelf: true, senderName: "Owner" }),
      },
    })
    expect(result?.message?.messageType).toBe("outgoing")
    expect(result?.contact).toEqual({ sourceId: "contact-uid" })
  })

  it("drops a payload that does not match the schema instead of throwing", async () => {
    const result = await receiveMessage({
      ctx,
      data: {
        integrationType: "zaloPersonal",
        integrationIdentifier: "owner",
        payload: { kind: "message" },
      },
    })
    expect(result).toBeNull()
  })
})

describe("toIncomingMessage", () => {
  it("copies a photo into storage, preferring the HD link", async () => {
    guardedGet.mockResolvedValue(answer("image/jpeg"))
    storeIncomingImage.mockResolvedValue({
      originPath: "workspace/1/abc",
      mimeType: "image/jpeg",
      size: 4,
      optimized: false,
    })
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "chat.photo",
        content: {
          title: "",
          href: "https://photo.zdn.vn/normal.jpg",
          params: JSON.stringify({ hd: "https://photo.zdn.vn/hd.jpg" }),
        },
      }),
    )
    expect(guardedGet).toHaveBeenCalledWith(
      expect.objectContaining({ start: "https://photo.zdn.vn/hd.jpg" }),
    )
    expect(message.attachments).toEqual([
      expect.objectContaining({
        sourceId: "m-1",
        fileType: "image",
        originPath: "workspace/1/abc",
        isPhotoMessage: true,
      }),
    ])
    expect(message.text).toBeUndefined()
  })

  it("keeps the Zalo link when the copy fails, so the message is not lost", async () => {
    guardedGet.mockRejectedValue(new Error("timeout"))
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "share.file",
        content: {
          title: "bao-gia.pdf",
          href: "https://f.zdn.vn/file/bao-gia.pdf",
          params: '{"fileSize":"2048","fileExt":"pdf"}',
        },
      }),
    )
    expect(message.attachments).toEqual([
      expect.objectContaining({
        fileType: "file",
        name: "bao-gia.pdf",
        originPath: "https://f.zdn.vn/file/bao-gia.pdf",
        mimeType: "application/pdf",
        size: 2048,
      }),
    ])
  })

  it("never stores a file as a type the browser would run", async () => {
    guardedGet.mockResolvedValue(answer("text/html; charset=utf-8"))
    storeIncomingImage.mockResolvedValue({
      originPath: "workspace/1/abc",
      mimeType: "application/octet-stream",
      size: 4,
      optimized: false,
    })
    await toIncomingMessage(
      ctx,
      payload({
        msgType: "share.file",
        content: {
          title: "page.html",
          href: "https://f.zdn.vn/file/page.html",
          params: '{"fileSize":"4"}',
        },
      }),
    )
    expect(storeIncomingImage).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "application/octet-stream" }),
    )
  })

  it("does not download files over the size limit", async () => {
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "share.file",
        content: {
          title: "video.mp4",
          href: "https://f.zdn.vn/file/video.mp4",
          params: JSON.stringify({ fileSize: String(200 * 1024 * 1024) }),
        },
      }),
    )
    expect(guardedGet).not.toHaveBeenCalled()
    expect(message.attachments?.[0]?.originPath).toBe(
      "https://f.zdn.vn/file/video.mp4",
    )
  })

  it("ignores a non-https media link", async () => {
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "chat.photo",
        content: { href: "http://169.254.169.254/latest" },
      }),
    )
    expect(guardedGet).not.toHaveBeenCalled()
    expect(message.attachments).toEqual([])
    expect(message.text).toBe("[chat.photo]")
  })

  it("reads a location with coordinates", async () => {
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "chat.location.new",
        content: {
          title: "Cửa hàng",
          params: JSON.stringify({ latitude: 10.77, longitude: 106.69 }),
        },
      }),
    )
    expect(message.contentType).toBe("location")
    expect(message.contentAttributes).toEqual({
      latitude: "10.77",
      longitude: "106.69",
    })
  })

  it("turns a sticker and a link into readable text", async () => {
    expect(
      (
        await toIncomingMessage(
          ctx,
          payload({ msgType: "chat.sticker", content: {} }),
        )
      ).text,
    ).toBe("[sticker]")
    expect(
      (
        await toIncomingMessage(
          ctx,
          payload({
            msgType: "chat.link",
            content: { title: "Sản phẩm", href: "https://shop.vn/a" },
          }),
        )
      ).text,
    ).toBe("Sản phẩm\nhttps://shop.vn/a")
  })

  it("survives a broken params string", async () => {
    const message = await toIncomingMessage(
      ctx,
      payload({
        msgType: "chat.location.new",
        content: { title: "Nhà", params: "{not json" },
      }),
    )
    expect(message.text).toBe("Nhà")
  })
})
