import { describe, expect, it } from "vitest"
import { handleMessageStatus } from "../src/handlers/message/status"
import { smsStatusPayloadSchema } from "../src/schema"
import { makeCtx } from "./helpers"

const failed = {
  messageId: "SM1",
  to: "+15551234567",
  status: "failed",
  timestamp: 1_765_000_000_000,
  error: { code: 21_610, message: "Attempt to send to unsubscribed recipient" },
}

describe("sms status payload", () => {
  it("parses the fields the worker reads", () => {
    const p = smsStatusPayloadSchema.parse(failed)
    expect(p.messageId).toBe("SM1")
    expect(p.status).toBe("failed")
    expect(p.error?.code).toBe(21_610)
    expect(p.timestamp).toBe(1_765_000_000_000)
  })

  it("accepts a delivered status without error or timestamp", () => {
    expect(
      smsStatusPayloadSchema.parse({
        messageId: "SM2",
        to: "+1",
        status: "delivered",
        error: null,
      }).error,
    ).toBeNull()
  })

  it("rejects a non-terminal status", () => {
    expect(() =>
      smsStatusPayloadSchema.parse({ ...failed, status: "sent" }),
    ).toThrow()
  })
})

describe("sms handleMessageStatus", () => {
  it("returns the recipient as the contact", async () => {
    const r = await handleMessageStatus({
      ctx: makeCtx(),
      data: {
        integrationType: "sms",
        integrationIdentifier: "inbox-1",
        payload: failed,
      },
    })
    expect(r?.contact).toEqual({ sourceId: "+15551234567" })
  })

  it("rejects an invalid payload", async () => {
    await expect(
      handleMessageStatus({
        ctx: makeCtx(),
        data: {
          integrationType: "sms",
          integrationIdentifier: "inbox-1",
          payload: { ...failed, status: "sent" },
        },
      }),
    ).rejects.toThrow()
  })
})
