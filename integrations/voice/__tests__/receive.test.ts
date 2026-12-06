import { describe, expect, it, vi } from "vitest"

vi.mock("@chatbotx.io/redis", () => ({ voiceCallSessionStore: {} }))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))

import { receiveMessage } from "../src/handlers/message/receive"
import { voiceContactSourceId } from "../src/schema"
import { makeCtx } from "./helpers"

const HASHED_SOURCE_ID = /^CA1:[0-9a-f]{64}$/

const run = (payload: unknown) =>
  receiveMessage({
    ctx: makeCtx(),
    data: {
      integrationType: "voice",
      integrationIdentifier: "inbox-1",
      payload,
    },
  })

describe("voice receiveMessage", () => {
  it("receive: anonymous caller gets anonymous:{callId} sourceId", async () => {
    const r = await run({
      kind: "callStarted",
      provider: "twilio",
      callId: "CA1",
      from: null,
      to: "+15550000000",
    })
    expect(r?.contact.sourceId).toBe("anonymous:CA1")
    expect(r?.contact.phoneNumber).toBeUndefined()
    expect(r?.message?.sourceId).toBe("CA1:start")
    expect(r?.message?.text).toBe("Incoming call")
    expect(r?.quickReplyAction).toBeNull()
    expect(voiceContactSourceId({ from: "anonymous", callId: "CA2" })).toBe(
      "anonymous:CA2",
    )
    expect(voiceContactSourceId({ from: "+15551234567", callId: "CA2" })).toBe(
      "+15551234567",
    )
  })

  // Twilio turns a withheld caller id word into digits (help article 223179988).
  it.each([
    ["+266696687", "ANONYMOUS"],
    ["+7378742833", "RESTRICTED"],
    ["+2562533", "BLOCKED"],
    ["+8656696", "UNKNOWN"],
    ["+86282452253", "UNAVAILABLE"],
    ["+464", "EMPTY / no caller id"],
    ["266696687", "ANONYMOUS without +"],
    ["Anonymous", "word"],
    ["Restricted", "word"],
  ])("receive: withheld caller id %s (%s) gets a per-call contact and no phone number", async (from) => {
    const r = await run({
      kind: "callStarted",
      provider: "twilio",
      callId: "CA9",
      from,
      to: "+15550000000",
    })
    expect(r?.contact.sourceId).toBe("anonymous:CA9")
    expect(r?.contact.phoneNumber).toBeUndefined()
    expect(voiceContactSourceId({ from, callId: "CA8" })).toBe("anonymous:CA8")
  })

  it("receive: digits with postback set quickReplyAction", async () => {
    const r = await run({
      kind: "digits",
      provider: "twilio",
      callId: "CA1",
      from: "+15551234567",
      digits: "2",
      quickReplyPostback: "PAYLOAD_2",
    })
    expect(r?.quickReplyAction).toBe("PAYLOAD_2")
    expect(r?.message?.text).toBe("2")
    expect(r?.contact).toMatchObject({
      sourceId: "+15551234567",
      phoneNumber: "+15551234567",
    })

    const plain = await run({
      kind: "digits",
      provider: "twilio",
      callId: "CA1",
      from: "+15551234567",
      digits: "1234",
      quickReplyPostback: null,
    })
    expect(plain?.quickReplyAction).toBeNull()
    expect(plain?.message?.text).toBe("1234")
  })

  it("receive: speech becomes an incoming text message keyed by call", async () => {
    const r = await run({
      kind: "speech",
      provider: "twilio",
      callId: "CA1",
      from: "+15551234567",
      text: "hello there",
      confidence: 0.9,
      at: 1000,
    })
    expect(r?.message?.text).toBe("hello there")
    expect(r?.message?.sourceId).toMatch(HASHED_SOURCE_ID)
    expect(r?.quickReplyAction).toBeNull()
  })
})
