// @vitest-environment node

import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindService,
  mockFindNumber,
  mockFreeze,
  mockQueueAdd,
  mockFindContactInbox,
  mockSetSmsOptIn,
  mockOptOutByPhone,
} = vi.hoisted(() => ({
  mockFindService: vi.fn(),
  mockFindNumber: vi.fn(),
  mockFreeze: vi.fn(),
  mockQueueAdd: vi.fn(async () => undefined),
  mockFindContactInbox: vi.fn(),
  mockSetSmsOptIn: vi.fn(async (_input: unknown) => ({
    previous: true,
    current: false,
  })),
  mockOptOutByPhone: vi.fn(async (_input: unknown): Promise<string[]> => []),
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationSmsService: {
    findServiceById: mockFindService,
    findByServiceAndPhone: mockFindNumber,
    decryptAuthToken: vi.fn(async () => "auth-token"),
  },
  resolveWorkspaceFreezeReasonById: mockFreeze,
  contactInboxService: { findLatestBySource: mockFindContactInbox },
  contactService: {
    setSmsOptIn: mockSetSmsOptIn,
    optOutSmsByPhone: mockOptOutByPhone,
    // Mirrors the service: the contact, then every contact with the phone.
    recordSmsOptOut: async (input: {
      workspaceId: string
      contactId?: string
      phoneNumber: string
      source: string
    }) => {
      if (input.contactId) {
        await mockSetSmsOptIn({
          workspaceId: input.workspaceId,
          id: input.contactId,
          value: false,
          source: input.source,
        })
      }
      return await mockOptOutByPhone({
        workspaceId: input.workspaceId,
        phoneNumber: input.phoneNumber,
        source: input.source,
      })
    },
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  integrationQueue: { add: mockQueueAdd },
}))

vi.mock("@/integration", async () => {
  const { integration } = await import("@chatbotx.io/integration-sms")
  return { integrations: { sms: integration } }
})

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { POST } from "@/app/integrations/sms/twilio/[serviceId]/[action]/route"
import { isPublicRoute } from "@/lib/public-routes"

const FORM = {
  MessageSid: "SM1",
  From: "+15551234567",
  To: "+15550001111",
  Body: "hi",
  NumMedia: "0",
}

const sign = (url: string, params: Record<string, string>) =>
  createHmac("sha1", "auth-token")
    .update(
      Object.keys(params)
        .sort()
        .reduce((acc, k) => acc + k + params[k], url),
    )
    .digest("base64")

const request = (
  url: string,
  opts: {
    signature?: string
    headers?: Record<string, string>
    form?: Record<string, string>
  } = {},
) =>
  new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(opts.signature ? { "x-twilio-signature": opts.signature } : {}),
      ...opts.headers,
    },
    body: new URLSearchParams(opts.form ?? FORM).toString(),
  }) as never

const call = (req: unknown, serviceId = "42", action = "inbound") =>
  POST(req as never, { params: Promise.resolve({ serviceId, action }) })

const BASE_URL = "https://hooks.test/integrations/sms/twilio/42/inbound"

beforeEach(() => {
  vi.clearAllMocks()
  mockFindService.mockResolvedValue({
    id: "42",
    workspaceId: "ws-1",
    webhookBaseUrl: "https://hooks.test",
  })
  mockFindNumber.mockResolvedValue({ inboxId: "inbox-1" })
  mockFreeze.mockResolvedValue({ freezeReason: null })
})

describe("Twilio SMS route", () => {
  test("/integrations/sms is public", () => {
    expect(isPublicRoute("/integrations/sms/twilio/1/inbound")).toBe(true)
  })

  test("valid signature enqueues the inbound message", async () => {
    const res = await call(
      request("http://internal:3000/integrations/sms/twilio/42/inbound", {
        signature: sign(BASE_URL, FORM),
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("text/xml")
    expect(await res.text()).toBe("<Response/>")
    expect(mockFindNumber).toHaveBeenCalledWith({
      serviceId: "42",
      phoneNumber: "+15550001111",
    })
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "incomingMessage",
      expect.anything(),
      { jobId: "sms-inbound-SM1" },
    )
  })

  test("signature valid for the forwarded request URL is accepted", async () => {
    const actual = "https://edge.test/integrations/sms/twilio/42/inbound"
    const res = await call(
      request("http://internal:3000/integrations/sms/twilio/42/inbound", {
        signature: sign(actual, FORM),
        headers: {
          "x-forwarded-proto": "https",
          "x-forwarded-host": "edge.test",
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(mockQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("invalid signature → 403 and no job", async () => {
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, { ...FORM, Body: "x" }) }),
    )
    expect(res.status).toBe(403)
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("missing signature → 403", async () => {
    expect((await call(request(BASE_URL))).status).toBe(403)
  })

  test("frozen workspace → 200 empty TwiML, no job, no consent write", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, FORM) }),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("<Response/>")
    expect(mockQueueAdd).not.toHaveBeenCalled()
    expect(mockSetSmsOptIn).not.toHaveBeenCalled()
    expect(mockOptOutByPhone).not.toHaveBeenCalled()
  })

  test("frozen workspace still records a STOP from an existing contact", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    mockFindContactInbox.mockResolvedValue({ contactId: "contact-1" })
    const form = { ...FORM, Body: "STOP" }
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, form), form }),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("<Response/>")
    expect(mockQueueAdd).not.toHaveBeenCalled()
    expect(mockFindContactInbox).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      sourceId: "+15551234567",
      workspaceId: "ws-1",
    })
    expect(mockSetSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
      value: false,
      source: "keyword",
    })
    expect(mockOptOutByPhone).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      phoneNumber: "+15551234567",
      source: "keyword",
    })
  })

  test("frozen workspace: a STOP from a number with no SMS contact opts out the phone's other contacts", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    mockFindContactInbox.mockResolvedValue(undefined)
    mockOptOutByPhone.mockResolvedValueOnce(["contact-messenger"])
    const form = { ...FORM, Body: "STOP" }
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, form), form }),
    )
    expect(res.status).toBe(200)
    expect(mockSetSmsOptIn).not.toHaveBeenCalled()
    expect(mockOptOutByPhone).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      phoneNumber: "+15551234567",
      source: "keyword",
    })
  })

  test("frozen workspace: a START only opts in the SMS contact, never by phone", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    mockFindContactInbox.mockResolvedValue({ contactId: "contact-1" })
    const form = { ...FORM, Body: "START" }
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, form), form }),
    )
    expect(res.status).toBe(200)
    expect(mockSetSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
      value: true,
      source: "keyword",
    })
    expect(mockOptOutByPhone).not.toHaveBeenCalled()
  })

  test("frozen workspace: a STOP with a bad signature → 403, nothing written", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    mockFindContactInbox.mockResolvedValue({ contactId: "contact-1" })
    const form = { ...FORM, Body: "STOP" }
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, FORM), form }),
    )
    expect(res.status).toBe(403)
    expect(mockSetSmsOptIn).not.toHaveBeenCalled()
    expect(mockOptOutByPhone).not.toHaveBeenCalled()
  })

  test("unknown serviceId → 404", async () => {
    mockFindService.mockResolvedValue(null)
    expect((await call(request(BASE_URL), "42")).status).toBe(404)
  })

  test("non-numeric serviceId or unknown action → 404 without a lookup", async () => {
    for (const id of ["test", "0", "-5", "9223372036854775808"]) {
      expect((await call(request(BASE_URL), id)).status).toBe(404)
    }
    expect((await call(request(BASE_URL), "42", "bogus")).status).toBe(404)
    expect(mockFindService).not.toHaveBeenCalled()
  })

  test("To not in this service → 200, no job", async () => {
    mockFindNumber.mockResolvedValue(null)
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, FORM) }),
    )
    expect(res.status).toBe(200)
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })
})
