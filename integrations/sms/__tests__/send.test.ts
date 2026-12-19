import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it, vi } from "vitest"

vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { sendFlowStep, sendMessage } from "../src/handlers/message/send"
import { makeCtx } from "./helpers"

const MESSAGES_URL =
  "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json"
const contact = { id: "ci-1", sourceId: "+15551234567" }

const send = (text: string) =>
  sendMessage({
    ctx: makeCtx(),
    data: { contact, message: { id: "m1", text } },
  } as never)

describe("sms send", () => {
  it("sets MessagingServiceSid and From = inbox number", async () => {
    let form: URLSearchParams | undefined
    server.use(
      http.post(MESSAGES_URL, async ({ request }) => {
        form = new URLSearchParams(await request.text())
        return HttpResponse.json({ sid: "SM9" }, { status: 201 })
      }),
    )
    const r = await send("hello")
    expect(r).toEqual({ messageIds: ["SM9"], sentCount: 1 })
    expect(form?.get("MessagingServiceSid")).toBe("MG1")
    expect(form?.get("From")).toBe("+15550001111")
    expect(form?.get("To")).toBe("+15551234567")
    expect(form?.get("Body")).toBe("hello")
  })

  it("refuses a body over 1600 characters with a non-retryable ChannelError", async () => {
    const hit = vi.fn()
    server.use(
      http.post(MESSAGES_URL, () => {
        hit()
        return HttpResponse.json({ sid: "SM9" })
      }),
    )
    const err = await send("x".repeat(1601)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).isRetryable).toBe(false)
    expect((err as ChannelError).message).toBe(
      "SMS text exceeds 1600 characters",
    )
    expect(hit).not.toHaveBeenCalled()
  })

  it("21610 surfaces as a non-retryable ChannelError with code 21610", async () => {
    server.use(
      http.post(MESSAGES_URL, () =>
        HttpResponse.json(
          { code: 21_610, message: "unsubscribed" },
          { status: 400 },
        ),
      ),
    )
    const err = (await send("hi").catch((e: unknown) => e)) as ChannelError
    expect(err).toBeInstanceOf(ChannelError)
    expect(err.isRetryable).toBe(false)
    expect(String(err.code)).toBe("21610")
  })

  it("a Twilio 5xx maps to a NETWORK_ERROR ChannelError", async () => {
    server.use(
      http.post(MESSAGES_URL, () =>
        HttpResponse.json({ message: "boom" }, { status: 503 }),
      ),
    )
    const err = (await send("hi").catch((e: unknown) => e)) as ChannelError
    expect(err).toBeInstanceOf(ChannelError)
    expect(err.category).toBe(ChannelErrorCategory.NETWORK_ERROR)
  })

  it("a network failure (fetch TypeError) maps to NETWORK_ERROR", async () => {
    server.use(http.post(MESSAGES_URL, () => HttpResponse.error()))
    const err = (await send("hi").catch((e: unknown) => e)) as ChannelError
    expect(err).toBeInstanceOf(ChannelError)
    expect(err.category).toBe(ChannelErrorCategory.NETWORK_ERROR)
  })

  it("an aborted request (timeout) maps to NETWORK_ERROR", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))
    const err = (await send("hi").catch((e: unknown) => e)) as ChannelError
    spy.mockRestore()
    expect(err).toBeInstanceOf(ChannelError)
    expect(err.category).toBe(ChannelErrorCategory.NETWORK_ERROR)
  })

  it("sendText flow step sends the text", async () => {
    server.use(
      http.post(MESSAGES_URL, () =>
        HttpResponse.json({ sid: "SM8" }, { status: 201 }),
      ),
    )
    const r = await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "f1",
        step: { stepType: "sendText", text: "hello" },
      },
    } as never)
    expect(r).toEqual({ messageIds: ["SM8"], sentCount: 1 })
  })

  it("refuses an unsupported flow step with a non-retryable ChannelError, sending nothing", async () => {
    const hit = vi.fn()
    server.use(
      http.post(MESSAGES_URL, () => {
        hit()
        return HttpResponse.json({ sid: "SM9" })
      }),
    )
    const err = await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "f1",
        step: { stepType: "sendImage", url: "https://x/y.png" },
      },
    } as never).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).isRetryable).toBe(false)
    expect((err as ChannelError).code).toBe("sms_unsupported_step")
    expect((err as ChannelError).message).toBe(
      'SMS does not support the "sendImage" flow step',
    )
    expect(hit).not.toHaveBeenCalled()
  })

  it("refuses a sendText step without text with a non-retryable ChannelError", async () => {
    const err = await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "f1",
        step: { stepType: "sendText", text: "  " },
      },
    } as never).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).isRetryable).toBe(false)
    expect((err as ChannelError).code).toBe("sms_empty_text")
  })

  it("refuses a message without text with a non-retryable ChannelError", async () => {
    const err = await send("").catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).isRetryable).toBe(false)
    expect((err as ChannelError).code).toBe("sms_empty_text")
  })

  it("refuses a message with an attachment instead of sending the text alone", async () => {
    let called = false
    server.use(
      http.post(MESSAGES_URL, () => {
        called = true
        return HttpResponse.json({ sid: "SM1" }, { status: 201 })
      }),
    )
    const err = await sendMessage({
      ctx: makeCtx(),
      data: {
        contact,
        message: {
          id: "m1",
          text: "here is your invoice",
          attachments: [{ fileType: "file", dataUrl: "https://x/i.pdf" }],
        },
      },
    } as never).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelError)
    expect((err as ChannelError).isRetryable).toBe(false)
    expect((err as ChannelError).code).toBe("sms_attachments_unsupported")
    expect(called).toBe(false)
  })
})
