import { createHmac } from "node:crypto"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test, vi } from "vitest"
import { receiveMessage } from "../src/handlers/message/incoming-message"
import { webhookHandler } from "../src/handlers/webhook"
import { logger } from "../src/lib/logger"
import { messengerAttachmentSchema } from "../src/schema"

// A host outside Meta goes through the checked download: it is public here and
// its pinned request is served by msw, which only sees the global `fetch`.
vi.mock("@chatbotx.io/utils/net/ssrf-guard", () => ({
  checkSsrfSafety: async () => ({
    unsafe: false,
    resolvedIps: ["93.184.216.34"],
  }),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: (input: {
    headers?: Record<string, string>
    signal?: AbortSignal
    url: string
  }) =>
    globalThis.fetch(input.url, {
      headers: input.headers,
      redirect: "manual",
      signal: input.signal,
    }),
}))

const item = (message: Record<string, unknown>) => ({
  sender: { id: "user-1" },
  recipient: { id: "page-1" },
  timestamp: 1,
  message,
})
const payload = (message: Record<string, unknown>) => ({
  object: "page",
  entry: [{ id: "page-1", time: 1, messaging: [item(message)] }],
})
const receive = (message: Record<string, unknown>) =>
  receiveMessage({
    ctx: {
      auth: {
        metadata: { pageId: "page-1" },
        tokens: { accessToken: "token" },
      },
      uploader: { putObject: vi.fn() },
      storagePrefix: "test",
    } as never,
    data: {
      integrationType: "messenger",
      integrationIdentifier: "page-1",
      payload: payload(message),
    },
  })
const post = async (message: Record<string, unknown>) => {
  const body = JSON.stringify(payload(message))
  const queue = { add: vi.fn() }
  await webhookHandler({
    config: { clientSecret: "secret" },
    req: new Request("https://example.com", {
      method: "POST",
      body,
      headers: {
        "x-hub-signature-256": `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`,
      },
    }),
    queue,
  } as never)
  return queue
}

describe("Messenger documented attachment events", () => {
  test.each([
    undefined,
    "hello",
  ])("payload-less fallback is processed with text %s", async (text) => {
    const message = { mid: "mid-1", text, attachments: [{ type: "fallback" }] }
    const queue = await post(message)
    expect(queue.add).toHaveBeenCalledWith("incomingMessage", expect.anything())
    const result = await receive(message)
    expect(result.message).toMatchObject({
      text,
      contentAttributes: {
        type: "unsupported_content",
        channelContentType: "fallback",
      },
    })
  })

  test("invalid payload preserves text and sibling media", async () => {
    const result = await receive({
      mid: "mid-1",
      text: "hello",
      attachments: [
        { type: "fallback", payload: null },
        {
          type: "image",
          payload: { url: "https://scontent.xx.fbcdn.net/photo.jpg" },
        },
      ],
    })
    expect(result.message?.text).toBe("hello")
    expect(result.message?.attachments).toHaveLength(1)
    expect(result.message?.contentAttributes).toMatchObject({
      type: "unsupported_content",
    })
  })

  test("admin text without a message id is skipped", async () => {
    const warn = vi.spyOn(logger, "warn")
    const debug = vi.spyOn(logger, "debug")
    const queue = await post({
      admin_text: "Human requested",
      handoff_reason: "human_requested",
    })
    expect(queue.add).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(debug).toHaveBeenCalledWith(
      { hasAdminText: true, reason: "human_requested" },
      "Messenger message without mid skipped",
    )
    warn.mockRestore()
    debug.mockRestore()
  })

  test("a message without mid or admin text is skipped, not queued", async () => {
    const debug = vi.spyOn(logger, "debug")
    const queue = await post({ text: "orphan" })
    expect(queue.add).not.toHaveBeenCalled()
    expect(debug).toHaveBeenCalledWith(
      { hasAdminText: false, reason: undefined },
      "Messenger message without mid skipped",
    )
    debug.mockRestore()
  })

  test.each([
    "reel",
    "ig_reel",
    "post",
    "ig_post",
  ])("keeps the old handling for a shared %s: fallback with its url", (type) => {
    expect(
      messengerAttachmentSchema.parse({
        type,
        payload: { url: "https://example.com/share", title: "T", id: 1 },
      }),
    ).toEqual({
      type: "fallback",
      payload: { url: "https://example.com/share" },
    })
  })

  test("a shared reel is downloaded as before and the text is unchanged", async () => {
    server.use(
      http.get(
        "https://example.com/reel.mp4",
        () =>
          new HttpResponse(new Uint8Array([1, 2]), {
            headers: { "content-type": "video/mp4" },
          }),
      ),
    )
    const result = await receive({
      mid: "mid-1",
      text: "See this",
      attachments: [
        { type: "reel", payload: { url: "https://example.com/reel.mp4" } },
      ],
    })
    expect(result.message?.text).toBe("See this")
    expect(result.message?.attachments).toHaveLength(1)
    expect(result.message?.contentAttributes).toBeUndefined()
  })

  test("prefers a sticker over its transition image", async () => {
    server.use(
      http.get(
        "https://scontent.xx.fbcdn.net/sticker.jpg",
        () =>
          new HttpResponse(new Uint8Array([1, 2]), {
            headers: { "content-type": "image/png" },
          }),
      ),
    )
    const result = await receive({
      mid: "mid-1",
      attachments: [
        {
          type: "image",
          payload: {
            url: "https://scontent.xx.fbcdn.net/image.jpg",
            sticker_id: "123",
          },
        },
        {
          type: "sticker",
          payload: {
            url: "https://scontent.xx.fbcdn.net/sticker.jpg",
            sticker_id: "123",
          },
        },
      ],
    })
    expect(result.message?.attachments).toHaveLength(1)
  })
})
