import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { decryptText, store } = vi.hoisted(() => ({
  decryptText: vi.fn(async () => "token"),
  store: vi.fn(),
}))
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: { decryptText } }))
vi.mock("@chatbotx.io/utils/store-incoming-image", () => ({
  storeIncomingImage: store,
  toStoredMediaFields: (s: Record<string, unknown>) => s,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { receiveMessage } from "../src/handlers/message/receive"
import { makeCtx } from "./helpers"

const payload = (over: Record<string, unknown> = {}) => ({
  messageSid: "SM1",
  from: "+15551234567",
  to: "+15550001111",
  body: "hi",
  media: [],
  optOutType: null,
  ...over,
})

const run = (p: unknown) =>
  receiveMessage({
    ctx: makeCtx(),
    data: {
      integrationType: "sms",
      integrationIdentifier: "inbox-1",
      payload: p,
    },
  })

beforeEach(() => {
  store.mockReset()
  store.mockResolvedValue({
    originPath: "ws-1/x",
    mimeType: "image/jpeg",
    size: 3,
    optimized: false,
  })
})

describe("sms receiveMessage", () => {
  it("new contact gets phoneNumber = From", async () => {
    const r = await run(payload())
    expect(r.contact).toEqual({
      sourceId: "+15551234567",
      phoneNumber: "+15551234567",
    })
    expect(r.message?.sourceId).toBe("SM1")
    expect(r.message?.text).toBe("hi")
    expect(r.smsConsent).toBeNull()
  })

  it("carries the consent keyword", async () => {
    expect((await run(payload({ body: "STOP" }))).smsConsent).toBe("optOut")
  })

  it("MMS media is downloaded with Basic auth and re-hosted", async () => {
    let seenAuth: string | null = null
    server.use(
      http.get("https://api.twilio.com/media/ME1", ({ request }) => {
        seenAuth = request.headers.get("authorization")
        return new HttpResponse(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/jpeg" },
        })
      }),
    )
    const r = await run(
      payload({
        media: [
          {
            url: "https://api.twilio.com/media/ME1",
            contentType: "image/jpeg",
          },
        ],
      }),
    )
    expect(seenAuth).toBe(`Basic ${btoa("AC1:token")}`)
    expect(store).toHaveBeenCalledOnce()
    expect(r.message?.attachments).toHaveLength(1)
    expect(r.message?.attachments?.[0]).toMatchObject({
      sourceId: "SM1:0",
      fileType: "image",
      originPath: "ws-1/x",
    })
  })

  it("a failed media download still stores the text", async () => {
    server.use(
      http.get(
        "https://api.twilio.com/media/ME2",
        () => new HttpResponse(null, { status: 500 }),
      ),
    )
    const r = await run(
      payload({
        body: "look",
        media: [
          { url: "https://api.twilio.com/media/ME2", contentType: "image/png" },
        ],
      }),
    )
    expect(r.message?.text).toBe("look")
    expect(r.message?.attachments).toEqual([])
    expect(store).not.toHaveBeenCalled()
  })

  it("a media download that times out is skipped and the text is still stored", async () => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(
        AbortSignal.abort(new DOMException("timed out", "TimeoutError")),
      )
    const hit = vi.fn()
    server.use(
      http.get("https://api.twilio.com/media/ME3", () => {
        hit()
        return new HttpResponse(new Uint8Array([1]))
      }),
    )
    try {
      const r = await run(
        payload({
          body: "slow",
          media: [
            {
              url: "https://api.twilio.com/media/ME3",
              contentType: "image/png",
            },
          ],
        }),
      )
      expect(timeout).toHaveBeenCalledWith(30_000)
      expect(hit).not.toHaveBeenCalled()
      expect(r.message?.text).toBe("slow")
      expect(r.message?.attachments).toEqual([])
      expect(store).not.toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
    }
  })

  it("a foreign-host MediaUrl makes no request and the text is still stored", async () => {
    const hit = vi.fn()
    server.use(
      http.get("https://evil.example/media", ({ request }) => {
        hit(request.headers.get("authorization"))
        return new HttpResponse(new Uint8Array([1]))
      }),
    )
    const r = await run(
      payload({
        body: "hello",
        media: [
          { url: "https://evil.example/media", contentType: "image/png" },
        ],
      }),
    )
    expect(hit).not.toHaveBeenCalled()
    expect(store).not.toHaveBeenCalled()
    expect(r.message?.text).toBe("hello")
    expect(r.message?.attachments).toEqual([])
  })

  it("an http: Twilio URL is refused", async () => {
    const hit = vi.fn()
    server.use(
      http.get("http://api.twilio.com/media/ME3", () => {
        hit()
        return new HttpResponse(new Uint8Array([1]))
      }),
    )
    const r = await run(
      payload({
        media: [
          { url: "http://api.twilio.com/media/ME3", contentType: "image/png" },
        ],
      }),
    )
    expect(hit).not.toHaveBeenCalled()
    expect(r.message?.attachments).toEqual([])
  })

  it("follows one redirect without the Authorization header", async () => {
    let cdnAuth: string | null = "unset"
    server.use(
      http.get("https://api.twilio.com/media/ME4", () =>
        HttpResponse.redirect("https://media.cdn.example/ME4", 307),
      ),
      http.get("https://media.cdn.example/ME4", ({ request }) => {
        cdnAuth = request.headers.get("authorization")
        return new HttpResponse(new Uint8Array([1, 2]), {
          headers: { "content-type": "image/png" },
        })
      }),
    )
    const r = await run(
      payload({
        media: [
          { url: "https://api.twilio.com/media/ME4", contentType: "image/png" },
        ],
      }),
    )
    expect(cdnAuth).toBeNull()
    expect(r.message?.attachments).toHaveLength(1)
  })
})
