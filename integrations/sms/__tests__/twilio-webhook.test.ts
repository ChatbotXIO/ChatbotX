import { describe, expect, it, vi } from "vitest"
import {
  handleSmsTwilioWebhook,
  SmsTwilioSignatureError,
} from "../src/handlers/twilio-webhook"
import { smsTwilioUrl } from "../src/twilio/urls"

const run = async (
  action: "inbound" | "status",
  params: Record<string, string>,
  opts: {
    valid?: boolean
    inboxId?: string | null
    recordConsent?: (input: unknown) => Promise<void>
  } = {},
) => {
  const verifySignature = vi.fn(() => opts.valid ?? true)
  const resolveInboxId = vi.fn(async () =>
    opts.inboxId === undefined ? "inbox-1" : opts.inboxId,
  )
  const queue = { add: vi.fn(async () => undefined) }
  const out = await handleSmsTwilioWebhook({
    config: {
      action,
      serviceId: "42",
      workspaceId: "ws-1",
      baseUrl: "https://hooks.test/",
      verifySignature,
      resolveInboxId,
      ...(opts.recordConsent
        ? { frozen: { recordConsent: opts.recordConsent } }
        : {}),
    },
    params,
    queue,
  })
  return { out, queue, verifySignature, resolveInboxId }
}

const inbound = {
  MessageSid: "SM1",
  From: "+15551234567",
  To: "+15550001111",
  Body: "hi",
  NumMedia: "1",
  MediaUrl0: "https://api.twilio.com/m/1",
  MediaContentType0: "image/png",
}

describe("smsTwilioUrl", () => {
  it("builds the callback URL without a double slash", () => {
    expect(smsTwilioUrl("https://hooks.test/", "42", "inbound")).toBe(
      "https://hooks.test/integrations/sms/twilio/42/inbound",
    )
  })
})

describe("handleSmsTwilioWebhook", () => {
  it("throws on an invalid signature and enqueues nothing", async () => {
    const queue = { add: vi.fn() }
    await expect(
      handleSmsTwilioWebhook({
        config: {
          action: "inbound",
          serviceId: "42",
          workspaceId: "ws-1",
          baseUrl: "https://hooks.test",
          verifySignature: () => false,
          resolveInboxId: async () => "inbox-1",
        },
        params: inbound,
        queue,
      }),
    ).rejects.toBeInstanceOf(SmsTwilioSignatureError)
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("inbound enqueues incomingMessage with jobId sms-inbound-<MessageSid>", async () => {
    const { out, queue, verifySignature, resolveInboxId } = await run(
      "inbound",
      inbound,
    )
    expect(out).toBe("<Response/>")
    expect(verifySignature).toHaveBeenCalledWith(
      "https://hooks.test/integrations/sms/twilio/42/inbound",
      inbound,
    )
    expect(resolveInboxId).toHaveBeenCalledWith("+15550001111")
    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      {
        type: "incomingMessage",
        data: {
          integrationType: "sms",
          integrationIdentifier: "inbox-1",
          payload: {
            messageSid: "SM1",
            from: "+15551234567",
            to: "+15550001111",
            body: "hi",
            media: [
              { url: "https://api.twilio.com/m/1", contentType: "image/png" },
            ],
            optOutType: null,
          },
        },
      },
      { jobId: "sms-inbound-SM1" },
    )
  })

  it("passes OptOutType through", async () => {
    const { queue } = await run("inbound", { ...inbound, OptOutType: "STOP" })
    expect(queue.add.mock.calls[0]?.[1].data.payload.optOutType).toBe("STOP")
  })

  it("duplicate inbound MessageSid enqueues one job", async () => {
    const seen = new Set<string>()
    const queue = {
      add: vi.fn((_n: string, _p: unknown, o: { jobId: string }) => {
        seen.add(o.jobId)
        return Promise.resolve()
      }),
    }
    const config = {
      action: "inbound" as const,
      serviceId: "42",
      workspaceId: "ws-1",
      baseUrl: "https://hooks.test",
      verifySignature: () => true,
      resolveInboxId: async () => "inbox-1",
    }
    await handleSmsTwilioWebhook({ config, params: inbound, queue })
    await handleSmsTwilioWebhook({ config, params: inbound, queue })
    expect(seen.size).toBe(1)
  })

  it("To not in this service returns empty TwiML and enqueues nothing", async () => {
    const { out, queue } = await run("inbound", inbound, { inboxId: null })
    expect(out).toBe("<Response/>")
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("status undelivered 30003 enqueues messageStatus failed with code", async () => {
    const params = {
      MessageSid: "SM9",
      MessageStatus: "undelivered",
      ErrorCode: "30003",
      From: "+15550001111",
      To: "+15551234567",
    }
    const { queue, resolveInboxId } = await run("status", params)
    expect(resolveInboxId).toHaveBeenCalledWith("+15550001111")
    const [name, job, opts] = queue.add.mock.calls[0] as unknown as [
      string,
      { type: string; data: { payload: Record<string, unknown> } },
      { jobId: string },
    ]
    expect(name).toBe("messageStatus")
    expect(job.type).toBe("messageStatus")
    expect(job.data.payload).toMatchObject({
      messageId: "SM9",
      to: "+15551234567",
      status: "failed",
      error: { code: 30_003, message: "Twilio error 30003" },
    })
    expect(typeof job.data.payload.timestamp).toBe("number")
    expect(opts.jobId).toBe("sms-status-SM9-failed")
  })

  it("status delivered enqueues delivered with a null error", async () => {
    const { queue } = await run("status", {
      MessageSid: "SM9",
      MessageStatus: "delivered",
      From: "+15550001111",
      To: "+15551234567",
    })
    expect(queue.add.mock.calls[0]?.[1].data.payload).toMatchObject({
      status: "delivered",
      error: null,
    })
  })

  it("status sent enqueues nothing", async () => {
    const { out, queue } = await run("status", {
      MessageSid: "SM9",
      MessageStatus: "sent",
      From: "+15550001111",
      To: "+15551234567",
    })
    expect(out).toBe("<Response/>")
    expect(queue.add).not.toHaveBeenCalled()
  })

  describe("frozen workspace", () => {
    it("records STOP as an opt-out and enqueues nothing", async () => {
      const recordConsent = vi.fn(async () => undefined)
      const { out, queue, resolveInboxId } = await run(
        "inbound",
        { ...inbound, Body: " Stop " },
        { recordConsent },
      )
      expect(out).toBe("<Response/>")
      expect(queue.add).not.toHaveBeenCalled()
      expect(resolveInboxId).toHaveBeenCalledWith("+15550001111")
      expect(recordConsent).toHaveBeenCalledWith({
        inboxId: "inbox-1",
        sourceId: "+15551234567",
        consent: "optOut",
      })
    })

    it("records Twilio's OptOutType START as an opt-in", async () => {
      const recordConsent = vi.fn(async () => undefined)
      await run(
        "inbound",
        { ...inbound, Body: "please", OptOutType: "START" },
        { recordConsent },
      )
      expect(recordConsent).toHaveBeenCalledWith(
        expect.objectContaining({ consent: "optIn" }),
      )
    })

    it("drops an ordinary message without recording consent", async () => {
      const recordConsent = vi.fn(async () => undefined)
      const { queue } = await run("inbound", inbound, { recordConsent })
      expect(recordConsent).not.toHaveBeenCalled()
      expect(queue.add).not.toHaveBeenCalled()
    })

    it("drops a status callback", async () => {
      const recordConsent = vi.fn(async () => undefined)
      const { queue } = await run(
        "status",
        { MessageSid: "SM1", MessageStatus: "delivered", From: "+1", To: "+2" },
        { recordConsent },
      )
      expect(queue.add).not.toHaveBeenCalled()
      expect(recordConsent).not.toHaveBeenCalled()
    })

    it("still refuses an invalid signature", async () => {
      const recordConsent = vi.fn(async () => undefined)
      await expect(
        run(
          "inbound",
          { ...inbound, Body: "STOP" },
          {
            valid: false,
            recordConsent,
          },
        ),
      ).rejects.toBeInstanceOf(SmsTwilioSignatureError)
      expect(recordConsent).not.toHaveBeenCalled()
    })
  })
})
