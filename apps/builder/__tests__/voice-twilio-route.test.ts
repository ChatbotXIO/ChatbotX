// @vitest-environment node

import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindByInboxId,
  mockFreeze,
  mockHasPendingStepChallenge,
  mockQueueAdd,
  store,
} = vi.hoisted(() => ({
  mockFindByInboxId: vi.fn(),
  mockFreeze: vi.fn(),
  mockHasPendingStepChallenge: vi.fn(async () => false),
  mockQueueAdd: vi.fn(async () => undefined),
  store: {
    create: vi.fn(async () => "created" as "created" | "exists"),
    end: vi.fn(async () => undefined),
    takeHeldAnswer: vi.fn(async () => null),
  },
}))

vi.mock("@chatbotx.io/redis", async () => {
  const actual =
    await vi.importActual<typeof import("@chatbotx.io/redis")>(
      "@chatbotx.io/redis",
    )
  return { ...actual, voiceCallSessionStore: store }
})

vi.mock("@chatbotx.io/business", () => ({
  voiceIntegrationService: {
    findByInboxId: mockFindByInboxId,
    decryptTwilioAuthToken: vi.fn(async () => "auth-token"),
  },
  resolveWorkspaceFreezeReasonById: mockFreeze,
  conversationService: {
    hasPendingStepChallenge: mockHasPendingStepChallenge,
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  integrationQueue: { add: mockQueueAdd },
}))

vi.mock("@/integration", async () => {
  const { integration } = await import("@chatbotx.io/integration-voice")
  return { integrations: { voice: integration } }
})

vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) =>
    new URL(path, "https://broker.test").toString(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { POST } from "@/app/integrations/voice/twilio/[inboxId]/[action]/route"

const FORM = {
  CallSid: "CA1",
  From: "+15551234567",
  To: "+15550000000",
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
  opts: { signature?: string; headers?: Record<string, string> } = {},
) =>
  new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(opts.signature ? { "x-twilio-signature": opts.signature } : {}),
      ...opts.headers,
    },
    body: new URLSearchParams(FORM).toString(),
  }) as never

const call = (
  req: unknown,
  inboxId = "11800779496544721",
  action = "voice",
): Promise<Response> =>
  POST(req as never, { params: Promise.resolve({ inboxId, action }) })

const BASE_URL =
  "https://hooks.test/integrations/voice/twilio/11800779496544721/voice"

beforeEach(() => {
  vi.clearAllMocks()
  mockFindByInboxId.mockResolvedValue({
    id: "iv-1",
    inboxId: "11800779496544721",
    workspaceId: "ws-1",
    auth: { webhookBaseUrl: "https://hooks.test" },
  })
  mockFreeze.mockResolvedValue({ freezeReason: null })
  store.create.mockResolvedValue("created")
})

describe("Twilio voice route", () => {
  test("valid signature over the stored webhook base starts the call", async () => {
    const res = await call(
      request(
        "http://internal:3000/integrations/voice/twilio/11800779496544721/voice",
        {
          signature: sign(BASE_URL, FORM),
        },
      ),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("text/xml")
    expect(await res.text()).toContain("<Gather")
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "voiceCallStarted",
      expect.objectContaining({
        data: expect.objectContaining({
          integrationIdentifier: "11800779496544721",
        }),
      }),
    )
  })

  test("a signature over the actual (forwarded) request URL is accepted", async () => {
    const actual =
      "https://edge.test/integrations/voice/twilio/11800779496544721/voice"
    const res = await call(
      request(
        "http://internal:3000/integrations/voice/twilio/11800779496544721/voice",
        {
          signature: sign(actual, FORM),
          headers: {
            "x-forwarded-proto": "https",
            "x-forwarded-host": "edge.test",
          },
        },
      ),
    )
    expect(res.status).toBe(200)
  })

  test("without a stored base the broker origin is used", async () => {
    mockFindByInboxId.mockResolvedValue({
      id: "iv-1",
      inboxId: "11800779496544721",
      workspaceId: "ws-1",
      auth: {},
    })
    const res = await call(
      request(
        "http://internal:3000/integrations/voice/twilio/11800779496544721/voice",
        {
          signature: sign(
            "https://broker.test/integrations/voice/twilio/11800779496544721/voice",
            FORM,
          ),
        },
      ),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toContain(
      "https://broker.test/integrations/voice/twilio/11800779496544721/gather",
    )
  })

  test("a non-numeric or out-of-range inboxId → 404 without a lookup", async () => {
    for (const inboxId of [
      "test",
      "0",
      "-5",
      "12abc",
      "1.5",
      "9223372036854775808",
      "123456789012345678901",
    ]) {
      const res = await call(request(BASE_URL), inboxId)
      expect(res.status).toBe(404)
    }
    expect(mockFindByInboxId).not.toHaveBeenCalled()
  })

  test("a numeric unknown inboxId → 404", async () => {
    mockFindByInboxId.mockResolvedValue(undefined)
    const res = await call(request(BASE_URL), "42")
    expect(res.status).toBe(404)
    expect(mockFindByInboxId).toHaveBeenCalledWith({ inboxId: "42" })
  })

  test("invalid signature → 403", async () => {
    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, { ...FORM, To: "x" }) }),
    )
    expect(res.status).toBe(403)
    expect(store.create).not.toHaveBeenCalled()
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("frozen workspace returns <Reject/> and enqueues nothing", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })

    const res = await call(
      request(BASE_URL, { signature: sign(BASE_URL, FORM) }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("text/xml")
    expect(await res.text()).toContain("<Reject/>")
    expect(store.create).not.toHaveBeenCalled()
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("frozen workspace hangs up live-call callbacks and still ends the session on status", async () => {
    mockFreeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
    const urlFor = (action: string) =>
      `https://hooks.test/integrations/voice/twilio/11800779496544721/${action}`

    for (const action of ["gather", "next", "silence"]) {
      const res = await call(
        request(urlFor(action), { signature: sign(urlFor(action), FORM) }),
        "11800779496544721",
        action,
      )
      const body = await res.text()
      expect(body).toContain("<Hangup/>")
      expect(body).not.toContain("<Reject/>")
    }

    const statusForm = { ...FORM, CallStatus: "completed" }
    const res = await call(
      new Request(urlFor("status"), {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": sign(urlFor("status"), statusForm),
        },
        body: new URLSearchParams(statusForm).toString(),
      }),
      "11800779496544721",
      "status",
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("")
    expect(store.end).toHaveBeenCalledWith("CA1")
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("unknown inbox and unknown action → 404", async () => {
    mockFindByInboxId.mockResolvedValue(null)
    expect((await call(request(BASE_URL))).status).toBe(404)

    mockFindByInboxId.mockResolvedValue({ workspaceId: "ws-1", auth: {} })
    expect(
      (await call(request(BASE_URL), "11800779496544721", "bogus")).status,
    ).toBe(404)
  })
})
