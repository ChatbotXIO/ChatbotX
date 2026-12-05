// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({
  verify: vi.fn(),
  listByWorkspace: vi.fn(),
  freeze: vi.fn(),
  hasPending: vi.fn(async () => false),
  queueAdd: vi.fn(async () => undefined),
  openConversation: vi.fn(async () => undefined),
  getConversation: vi.fn(),
  handle: vi.fn(async (_props: unknown) => undefined),
  end: vi.fn(async () => undefined),
}))

vi.mock("@chatbotx.io/redis", async () => {
  const actual =
    await vi.importActual<typeof import("@chatbotx.io/redis")>(
      "@chatbotx.io/redis",
    )
  return {
    ...actual,
    voiceAudioCodesLink: {
      openConversation: m.openConversation,
      getConversation: m.getConversation,
    },
  }
})

vi.mock("@chatbotx.io/business", () => ({
  voiceAudioCodesEndpointService: { verify: m.verify },
  voiceIntegrationService: { listByWorkspace: m.listByWorkspace },
  resolveWorkspaceFreezeReasonById: m.freeze,
  conversationService: { hasPendingStepChallenge: m.hasPending },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  integrationQueue: { add: m.queueAdd },
}))

vi.mock("@chatbotx.io/integration-voice", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/integration-voice")
  >("@chatbotx.io/integration-voice")
  return {
    ...actual,
    handleAudioCodesActivities: m.handle,
    endAudioCodesCall: m.end,
  }
})

vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) =>
    new URL(path, "https://hooks.test").toString(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import {
  GET,
  POST,
} from "@/app/integrations/voice/audiocodes/[workspaceId]/[[...rest]]/route"

const WS = "11800779496544721"

const post = (
  rest: string[] | undefined,
  opts: { auth?: string | null; body?: unknown; workspaceId?: string } = {},
): Promise<Response> => {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (opts.auth !== null) {
    headers.authorization = opts.auth ?? "Bearer cbx_voice_good"
  }
  return POST(
    new Request("https://hooks.test/x", {
      method: "POST",
      headers,
      body: JSON.stringify(opts.body ?? {}),
    }) as never,
    { params: Promise.resolve({ workspaceId: opts.workspaceId ?? WS, rest }) },
  )
}

const activities = (callee: string) => ({
  activities: [{ type: "event", name: "start", parameters: { callee } }],
})

beforeEach(() => {
  vi.clearAllMocks()
  m.verify.mockImplementation(async ({ token }: { token: string }) =>
    token === "cbx_voice_good" ? { tokenHash: "hash-1" } : null,
  )
  m.freeze.mockResolvedValue({ freezeReason: null })
  m.getConversation.mockResolvedValue({ workspaceId: WS, tokenHash: "hash-1" })
  m.listByWorkspace.mockResolvedValue([])
})

describe("AudioCodes Bot API route", () => {
  test("GET probe answers without auth or DB read", async () => {
    const res = await GET(new Request("https://hooks.test/x") as never, {
      params: Promise.resolve({ workspaceId: WS, rest: undefined }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ type: "ac-bot-api", success: true })
    expect(m.verify).not.toHaveBeenCalled()
    expect(m.freeze).not.toHaveBeenCalled()
  })

  test("any other GET is 404", async () => {
    const res = await GET(new Request("https://hooks.test/x") as never, {
      params: Promise.resolve({ workspaceId: WS, rest: ["conversations"] }),
    })
    expect(res.status).toBe(404)
  })

  test("POST without or with a wrong bearer is 401", async () => {
    for (const auth of [null, "Bearer nope", "Basic abc"]) {
      const res = await post(undefined, { auth, body: { conversation: "c1" } })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({})
    }
    expect(m.openConversation).not.toHaveBeenCalled()
  })

  test("non-numeric workspaceId is 404", async () => {
    const res = await post(undefined, { workspaceId: "abc" })
    expect(res.status).toBe(404)
    expect(m.verify).not.toHaveBeenCalled()
  })

  test("create returns the four URLs and stores the conversation", async () => {
    const res = await post(undefined, { body: { conversation: "conv-1" } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      activitiesURL: `https://hooks.test/integrations/voice/audiocodes/${WS}/conversations/conv-1/activities`,
      refreshURL: `https://hooks.test/integrations/voice/audiocodes/${WS}/conversations/conv-1/refresh`,
      disconnectURL: `https://hooks.test/integrations/voice/audiocodes/${WS}/conversations/conv-1/disconnect`,
      websocketURL: "wss://hooks.test/ws/voice/audiocodes/conv-1",
      expiresSeconds: 120,
    })
    expect(m.openConversation).toHaveBeenCalledWith("conv-1", {
      workspaceId: WS,
      tokenHash: "hash-1",
    })
  })

  test("create over another workspace's live conversation is 409 and writes nothing", async () => {
    m.getConversation.mockResolvedValue({ workspaceId: "999", tokenHash: "h" })
    const res = await post(undefined, { body: { conversation: "conv-1" } })
    expect(res.status).toBe(409)
    expect(m.openConversation).not.toHaveBeenCalled()
  })

  test("create again in the same workspace overwrites", async () => {
    const res = await post(undefined, { body: { conversation: "conv-1" } })
    expect(res.status).toBe(200)
    expect(m.openConversation).toHaveBeenCalledTimes(1)
  })

  test("create with an unsafe or over-long conversation id is 400", async () => {
    for (const conversation of ["a/b", "a?b", "a b", "x".repeat(129)]) {
      const res = await post(undefined, { body: { conversation } })
      expect(res.status).toBe(400)
    }
    expect(m.openConversation).not.toHaveBeenCalled()
  })

  test("a UUID conversation id is accepted", async () => {
    const res = await post(undefined, {
      body: { conversation: "8ac25f17-7551-4524-a165-ad274a0ad0dd" },
    })
    expect(res.status).toBe(200)
  })

  test("conversation action with an unsafe id is 404", async () => {
    const res = await post(["conversations", "a%3Fb", "refresh"])
    expect(res.status).toBe(404)
    expect(m.getConversation).not.toHaveBeenCalled()
  })

  test("create without a conversation is 400", async () => {
    const res = await post(undefined, { body: {} })
    expect(res.status).toBe(400)
  })

  test("create for a frozen workspace is 403", async () => {
    m.freeze.mockResolvedValue({ freezeReason: "trial_expired" })
    const res = await post(undefined, { body: { conversation: "conv-1" } })
    expect(res.status).toBe(403)
    expect(m.openConversation).not.toHaveBeenCalled()
  })

  test("activities for another workspace's conversation is 404", async () => {
    m.getConversation.mockResolvedValue({ workspaceId: "999", tokenHash: "h" })
    const res = await post(["conversations", "conv-1", "activities"], {
      body: activities("x"),
    })
    expect(res.status).toBe(404)
    expect(m.handle).not.toHaveBeenCalled()
  })

  test("unknown conversation is 404", async () => {
    m.getConversation.mockResolvedValue(null)
    const res = await post(["conversations", "conv-1", "refresh"])
    expect(res.status).toBe(404)
  })

  test("activities passes the frame to the handler and answers {}", async () => {
    const res = await post(["conversations", "conv-1", "activities"], {
      body: activities("+15550000000"),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})
    const props = m.handle.mock.calls[0]?.[0] as never as {
      workspaceId: string
      conversationId: string
      frozen: boolean
    }
    expect(props).toMatchObject({
      workspaceId: WS,
      conversationId: "conv-1",
      frozen: false,
    })
  })

  const resolveWith = async (
    rows: Array<{ inboxId: string; phoneNumber: string; provider: string }>,
    callee: string,
  ) => {
    m.listByWorkspace.mockResolvedValue(rows)
    await post(["conversations", "conv-1", "activities"], {
      body: activities(callee),
    })
    const props = m.handle.mock.calls[0]?.[0] as never as {
      resolveInbox: (callee: string | null) => Promise<string | null>
    }
    return props.resolveInbox(callee)
  }

  test("falls back to the only AudioCodes inbox", async () => {
    expect(
      await resolveWith(
        [
          {
            inboxId: "i1",
            phoneNumber: "+15550000000",
            provider: "audiocodes",
          },
        ],
        "LiveHub",
      ),
    ).toBe("i1")
  })

  test("speaks the fallback line when callee matches none of several inboxes", async () => {
    expect(
      await resolveWith(
        [
          {
            inboxId: "i1",
            phoneNumber: "+15550000001",
            provider: "audiocodes",
          },
          {
            inboxId: "i2",
            phoneNumber: "+15550000002",
            provider: "audiocodes",
          },
        ],
        "LiveHub",
      ),
    ).toBeNull()
  })

  test("refresh returns expiresSeconds 120 and extends the record TTL", async () => {
    const res = await post(["conversations", "conv-1", "refresh"])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ expiresSeconds: 120 })
    expect(m.openConversation).toHaveBeenCalledWith("conv-1", {
      workspaceId: WS,
      tokenHash: "hash-1",
    })
  })

  test("disconnect ends the call", async () => {
    const res = await post(["conversations", "conv-1", "disconnect"])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})
    expect(m.end).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1" }),
    )
  })

  test("handler failure is 500 {}", async () => {
    m.handle.mockRejectedValueOnce(new Error("boom"))
    const res = await post(["conversations", "conv-1", "activities"], {
      body: activities("x"),
    })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({})
  })
})
