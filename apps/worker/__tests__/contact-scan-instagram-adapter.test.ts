import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  mockFindByIdForWorkspace,
  mockFindInbox,
  mockListInstagramConversations,
  mockListInstagramFacebookConversations,
  mockFetchInstagramMessages,
  mockFetchInstagramFacebookMessages,
} = vi.hoisted(() => ({
  mockFindByIdForWorkspace: vi.fn(),
  mockFindInbox: vi.fn(),
  mockListInstagramConversations: vi.fn(),
  mockListInstagramFacebookConversations: vi.fn(),
  mockFetchInstagramMessages: vi.fn(),
  mockFetchInstagramFacebookMessages: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  instagramIntegrationService: {
    findByIdForWorkspace: mockFindByIdForWorkspace,
  },
  inboxService: {
    find: mockFindInbox,
  },
  extractContactInfo: vi.fn(() => ({})),
}))

vi.mock("@chatbotx.io/integration-instagram/apis/sync", () => ({
  listInstagramConversations: mockListInstagramConversations,
  fetchInstagramConversationMessages: mockFetchInstagramMessages,
}))

vi.mock("@chatbotx.io/integration-instagram-facebook/apis/sync", () => ({
  listInstagramFacebookConversations: mockListInstagramFacebookConversations,
  fetchInstagramFacebookConversationMessages:
    mockFetchInstagramFacebookMessages,
}))

// The adapter now imports `withInlineRetry` from the Messenger coexist
// helpers (FIX 4). That module also imports `listMessages` from this
// package — stubbed here (unused by these tests) purely to keep the module
// graph hermetic instead of pulling in the real Graph HTTP client.
vi.mock("@chatbotx.io/integration-messenger/apis/sync", () => ({
  listMessages: vi.fn(),
}))

import { InstagramAPIException } from "@chatbotx.io/integration-instagram/exception"
import { instagramContactScanAdapter } from "../src/integration/handlers/contact-scan/adapters/instagram"

const workspaceId = "ws-1"
const integrationId = "int-instagram-1"
const igId = "ig-111"
const pageId = "page-222"

const fakeNativeIntegration = {
  id: integrationId,
  workspaceId,
  type: "instagram" as const,
  igId,
  pageId,
  inboxId: "inbox-1",
  auth: {
    tokens: { accessToken: "access-token-abc" },
    metadata: { version: "v20.0" },
  },
}

const fakeFacebookIntegration = {
  ...fakeNativeIntegration,
  type: "facebook" as const,
}

const fakeInbox = {
  id: "inbox-1",
  workspaceId,
  channel: "instagram",
}

const participant = (
  id: string,
  extra: { name?: string; username?: string } = {},
) => ({
  id,
  ...extra,
})

const nativeContext = {
  providerType: "instagram" as const,
  inbox: fakeInbox,
  accessToken: "token",
  version: "v20.0",
  igId,
}

const facebookContext = {
  providerType: "facebook" as const,
  inbox: fakeInbox,
  accessToken: "token",
  version: "v20.0",
  igId,
  pageId,
}

describe("instagramContactScanAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("channel/provider", () => {
    it("declares the instagram channel and provider", () => {
      expect(instagramContactScanAdapter.channel).toBe("instagram")
      expect(instagramContactScanAdapter.provider).toBe("instagram")
    })
  })

  describe("loadContext", () => {
    it("returns null when the integration is not found in this workspace", async () => {
      mockFindByIdForWorkspace.mockResolvedValue(undefined)

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toBeNull()
      expect(mockFindInbox).not.toHaveBeenCalled()
    })

    it("returns null when the integration's auth jsonb fails schema validation", async () => {
      mockFindByIdForWorkspace.mockResolvedValue({
        ...fakeNativeIntegration,
        auth: { tokens: { notAnAccessToken: true } },
      })

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toBeNull()
      expect(mockFindInbox).not.toHaveBeenCalled()
    })

    it("returns null when the inbox cannot be resolved in this workspace", async () => {
      mockFindByIdForWorkspace.mockResolvedValue(fakeNativeIntegration)
      mockFindInbox.mockResolvedValue(undefined)

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toBeNull()
      expect(mockFindInbox).toHaveBeenCalledWith({
        where: { id: fakeNativeIntegration.inboxId, workspaceId },
      })
    })

    it("resolves a native (type: instagram) context without a pageId field", async () => {
      mockFindByIdForWorkspace.mockResolvedValue(fakeNativeIntegration)
      mockFindInbox.mockResolvedValue(fakeInbox)

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toEqual({
        providerType: "instagram",
        inbox: fakeInbox,
        accessToken: "access-token-abc",
        version: "v20.0",
        igId,
      })
    })

    it("carries the Unified Login type of a native context", async () => {
      mockFindByIdForWorkspace.mockResolvedValue({
        ...fakeNativeIntegration,
        auth: {
          tokens: { accessToken: "system-user-token" },
          metadata: { version: "v20.0", loginType: "unified" },
        },
      })
      mockFindInbox.mockResolvedValue(fakeInbox)

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toEqual(
        expect.objectContaining({
          providerType: "instagram",
          accessToken: "system-user-token",
          loginType: "unified",
        }),
      )
    })

    it("resolves a Facebook-linked (type: facebook) context with pageId", async () => {
      mockFindByIdForWorkspace.mockResolvedValue(fakeFacebookIntegration)
      mockFindInbox.mockResolvedValue(fakeInbox)

      const context = await instagramContactScanAdapter.loadContext({
        workspaceId,
        integrationId,
      })

      expect(context).toEqual({
        providerType: "facebook",
        inbox: fakeInbox,
        accessToken: "access-token-abc",
        version: "v20.0",
        igId,
        pageId,
      })
    })
  })

  describe("listPage", () => {
    it("dispatches to listInstagramConversations for a native context", async () => {
      mockListInstagramConversations.mockResolvedValue({ data: [] })

      await instagramContactScanAdapter.listPage({ context: nativeContext })

      expect(mockListInstagramConversations).toHaveBeenCalledWith({
        igUserId: igId,
        accessToken: "token",
        version: "v20.0",
        after: undefined,
      })
      expect(mockListInstagramFacebookConversations).not.toHaveBeenCalled()
    })

    it("passes the Unified Login type so the native read goes to graph.facebook.com", async () => {
      mockListInstagramConversations.mockResolvedValue({ data: [] })

      await instagramContactScanAdapter.listPage({
        context: { ...nativeContext, loginType: "unified" as const },
      })

      expect(mockListInstagramConversations).toHaveBeenCalledWith(
        expect.objectContaining({ igUserId: igId, loginType: "unified" }),
      )
    })

    it("dispatches to listInstagramFacebookConversations for a Facebook-linked context", async () => {
      mockListInstagramFacebookConversations.mockResolvedValue({ data: [] })

      await instagramContactScanAdapter.listPage({
        context: facebookContext,
        cursor: "cursor-1",
      })

      expect(mockListInstagramFacebookConversations).toHaveBeenCalledWith({
        pageId,
        accessToken: "token",
        version: "v20.0",
        after: "cursor-1",
      })
      expect(mockListInstagramConversations).not.toHaveBeenCalled()
    })

    it("maps conversations to contacts via the shared normalizer, skipping the business's own participant", async () => {
      mockListInstagramConversations.mockResolvedValue({
        data: [
          {
            id: "conv-1",
            participants: {
              data: [
                participant(igId),
                participant("user-1", { name: "Bob Customer" }),
              ],
            },
            updated_time: "2026-01-01T00:00:00Z",
          },
        ],
        after: "cursor-2",
      })

      const page = await instagramContactScanAdapter.listPage({
        context: nativeContext,
      })

      expect(page.entries).toEqual([
        {
          conversationId: "conv-1",
          contact: {
            sourceId: "user-1",
            firstName: "Bob",
            lastName: "Customer",
            displayName: "Bob Customer",
          },
          updatedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ])
      expect(page.after).toBe("cursor-2")
    })

    it("falls back to the username when no display name is present", async () => {
      mockListInstagramConversations.mockResolvedValue({
        data: [
          {
            id: "conv-1",
            participants: {
              data: [participant("user-1", { username: "bob_ig" })],
            },
          },
        ],
      })

      const page = await instagramContactScanAdapter.listPage({
        context: nativeContext,
      })

      expect(page.entries[0].contact).toEqual({
        sourceId: "user-1",
        firstName: "bob_ig",
        lastName: undefined,
        sourceUsername: "bob_ig",
      })
      expect(page.entries[0].updatedAt).toBeNull()
    })

    it("skips a conversation whose only participant is the business account itself", async () => {
      mockListInstagramConversations.mockResolvedValue({
        data: [
          {
            id: "conv-1",
            participants: { data: [participant(igId)] },
            updated_time: "2026-01-01T00:00:00Z",
          },
        ],
      })

      const page = await instagramContactScanAdapter.listPage({
        context: nativeContext,
      })

      expect(page.entries).toEqual([])
    })

    it("maps app-usage headers to the neutral usage signal", async () => {
      mockListInstagramConversations.mockResolvedValue({
        data: [],
        appUsage: { call_count: 5, total_cputime: 10, total_time: 15 },
      })

      const page = await instagramContactScanAdapter.listPage({
        context: nativeContext,
      })

      expect(page.usageSignal).toEqual({ usagePercent: 15 })
    })

    it("returns a null usage signal when no app-usage header was present", async () => {
      mockListInstagramConversations.mockResolvedValue({ data: [] })

      const page = await instagramContactScanAdapter.listPage({
        context: nativeContext,
      })

      expect(page.usageSignal).toBeNull()
    })

    it("does not retry inline: a failure reaches the engine at once", async () => {
      const failure = new Error("boom")
      mockListInstagramConversations.mockRejectedValueOnce(failure)

      await expect(
        instagramContactScanAdapter.listPage({ context: nativeContext }),
      ).rejects.toBe(failure)
      expect(mockListInstagramConversations).toHaveBeenCalledTimes(1)
    })
  })

  describe("classifyError (through each provider's error mapper)", () => {
    type ExceptionFields = {
      httpStatusCode?: number
      code?: string | number
      type?: string
    }
    // Each provider throws its OWN exception class, which its own mapper reads.
    const apiException = (fields: ExceptionFields) =>
      new InstagramAPIException(
        "graph error",
        fields.httpStatusCode,
        fields.code,
        undefined,
        fields.type,
      )
    // The Facebook package exports no exception class, so its mapper is fed the
    // raw `{ httpStatus, errorBody }` origin shape it also understands.
    const facebookApiException = (fields: ExceptionFields) => ({
      httpStatus: fields.httpStatusCode,
      errorBody: { error: { code: fields.code, type: fields.type } },
    })
    const classify = (error: unknown, context = nativeContext) =>
      instagramContactScanAdapter.classifyError({ error, context })

    it("a 429 is rateLimited and a 500 is retryable", () => {
      expect(classify(apiException({ httpStatusCode: 429 }))).toBe(
        "rateLimited",
      )
      expect(classify(apiException({ httpStatusCode: 500 }))).toBe("retryable")
    })

    it("Graph code 190 (expired token) is tokenInvalid", () => {
      expect(
        classify(
          apiException({
            httpStatusCode: 401,
            code: 190,
            type: "OAuthException",
          }),
        ),
      ).toBe("tokenInvalid")
    })

    it.each([10, 200])("permission code %i is graphPermission", (code) => {
      expect(classify(apiException({ httpStatusCode: 403, code }))).toBe(
        "graphPermission",
      )
    })

    it.each([
      4, 17, 613,
    ])("Graph code %i is rateLimited on both providers", (code) => {
      const fields = { httpStatusCode: 400, code }
      expect(classify(apiException(fields), nativeContext)).toBe("rateLimited")
      expect(classify(facebookApiException(fields), facebookContext)).toBe(
        "rateLimited",
      )
    })

    it("code 80002 is rateLimited on both providers (reason only, so sends keep their category)", () => {
      const fields = { httpStatusCode: 400, code: 80_002 }
      expect(classify(apiException(fields), nativeContext)).toBe("rateLimited")
      expect(classify(facebookApiException(fields), facebookContext)).toBe(
        "rateLimited",
      )
    })

    it.each([
      32, 80_001,
    ])("code %i is rateLimited only for Instagram via Facebook", (code) => {
      const fields = { httpStatusCode: 400, code }
      expect(classify(facebookApiException(fields), facebookContext)).toBe(
        "rateLimited",
      )
      expect(classify(apiException(fields), nativeContext)).not.toBe(
        "rateLimited",
      )
    })

    it("an unrecognized code is unknown, and a plain error is unknown", () => {
      expect(classify(apiException({ httpStatusCode: 400, code: 999 }))).toBe(
        "unknown",
      )
      expect(classify(new Error("boom"))).toBe("unknown")
    })
  })

  describe("readBackoff", () => {
    it("reads Meta's wait (minutes) from the failed call's response headers", () => {
      const exception = new InstagramAPIException(
        "limit",
        429,
        4,
        undefined,
        undefined,
        {
          response: {
            headers: new Headers({
              "x-business-use-case-usage": JSON.stringify({
                "1": [
                  {
                    call_count: 96,
                    total_cputime: 10,
                    total_time: 10,
                    estimated_time_to_regain_access: 4,
                  },
                ],
              }),
            }),
          },
        },
      )

      expect(
        instagramContactScanAdapter.readBackoff({
          error: exception,
          context: nativeContext,
        }),
      ).toEqual({ usagePercent: 96, retryAfterMs: 240_000 })
    })

    it("returns null without a usage header", () => {
      expect(
        instagramContactScanAdapter.readBackoff({
          error: new Error("boom"),
          context: nativeContext,
        }),
      ).toBeNull()
    })
  })
})

describe("instagramContactScanAdapter — page size and message reads", () => {
  const signal = () => new AbortController().signal
  const customerMessage = {
    id: "m1",
    message: "call me 0912 345 678",
    from: { id: "user-1" },
    created_time: "2026-06-01T00:00:00+0000",
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ["native login", nativeContext, mockListInstagramConversations],
    [
      "Facebook-linked",
      facebookContext,
      mockListInstagramFacebookConversations,
    ],
  ])("lists with the given page size (%s)", async (_name, context, list) => {
    list.mockResolvedValue({ data: [] })

    await instagramContactScanAdapter.listPage({ context, limit: 25 })

    expect(list.mock.calls[0][0].limit).toBe(25)
  })

  it("passes the page size together with the Unified Login type", async () => {
    mockListInstagramConversations.mockResolvedValue({ data: [] })

    await instagramContactScanAdapter.listPage({
      context: { ...nativeContext, loginType: "unified" as const },
      limit: 25,
    })

    expect(mockListInstagramConversations).toHaveBeenCalledWith(
      expect.objectContaining({ loginType: "unified", limit: 25 }),
    )
  })

  it.each([
    [
      "native Instagram Login",
      nativeContext,
      mockFetchInstagramMessages,
      { loginType: undefined },
    ],
    [
      "Meta Unified Login",
      { ...nativeContext, loginType: "unified" as const },
      mockFetchInstagramMessages,
      { loginType: "unified" },
    ],
    [
      "Instagram via Facebook",
      facebookContext,
      mockFetchInstagramFacebookMessages,
      {},
    ],
  ])("reads messages without looking up details (%s)", async (_name, context, fetchMessages, extra) => {
    fetchMessages.mockResolvedValue({
      data: [customerMessage],
      after: "next",
      appUsage: { call_count: 10, total_time: 30 },
    })

    const page = await instagramContactScanAdapter.readMessagePage({
      context,
      conversationId: "conv-1",
      peerId: "user-1",
      cursor: "cur",
      signal: signal(),
    })

    expect(fetchMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        accessToken: "token",
        after: "cur",
        hydrateDetails: false,
        ...extra,
      }),
    )
    expect(page.rows).toEqual([
      {
        createdAt: new Date("2026-06-01T00:00:00+0000"),
        text: "call me 0912 345 678",
        fromCustomer: true,
        hasContent: true,
      },
    ])
    expect(page.after).toBe("next")
    expect(page.complete).toBe(true)
    expect(page.usageSignal).toMatchObject({ usagePercent: 30 })
  })

  it("a ref-only message makes the page incomplete, and is not counted as content", async () => {
    mockFetchInstagramMessages.mockResolvedValue({
      data: [customerMessage, { id: "m0" }],
    })

    const page = await instagramContactScanAdapter.readMessagePage({
      context: nativeContext,
      conversationId: "conv-1",
      peerId: "user-1",
      signal: signal(),
    })

    expect(page.complete).toBe(false)
    expect(page.rows[1]).toMatchObject({ hasContent: false, text: null })
  })

  it("only a message authored by the contact is the customer's", async () => {
    mockFetchInstagramMessages.mockResolvedValue({
      data: [
        { id: "a", message: "x1234", from: { id: igId } },
        { id: "b", message: "x1234", from: { id: "another" } },
        { id: "c", message: "x1234" },
      ],
    })

    const page = await instagramContactScanAdapter.readMessagePage({
      context: nativeContext,
      conversationId: "conv-1",
      peerId: "user-1",
      signal: signal(),
    })

    expect(page.rows.map((row) => row.fromCustomer)).toEqual([
      false,
      false,
      false,
    ])
  })

  describe("isConversationUnavailable", () => {
    // The Facebook package's mapper reads the raw `{ httpStatus, errorBody }` origin shape.
    const facebookError = (httpStatus: number, code: number) => ({
      httpStatus,
      errorBody: { error: { code, type: "OAuthException" } },
    })
    const gone = (error: unknown, context = facebookContext) =>
      instagramContactScanAdapter.isConversationUnavailable({ error, context })

    it("Instagram via Facebook: HTTP 400 code 9000001 (message deleted) is gone", () => {
      expect(gone(facebookError(400, 9_000_001))).toBe(true)
    })

    it.each([
      ["the same code on another status", facebookError(500, 9_000_001)],
      ["the ambiguous 100/33 answer", facebookError(400, 100)],
      ["a token error", facebookError(400, 190)],
      ["a transient 500 code 1", facebookError(500, 1)],
      ["a plain error", new Error("boom")],
    ])("Instagram via Facebook: %s is not gone", (_name, error) => {
      expect(gone(error)).toBe(false)
    })

    it("Instagram Login has no proven answer: even 9000001 stays systemic", () => {
      const error = new InstagramAPIException(
        "deleted",
        400,
        9_000_001,
        undefined,
        "OAuthException",
      )

      expect(gone(error, nativeContext)).toBe(false)
      expect(
        gone(error, { ...nativeContext, loginType: "unified" as const }),
      ).toBe(false)
    })
  })

  it("a failed read reaches the engine unchanged, and an aborted walk reads nothing", async () => {
    const failure = new Error("graph down")
    mockFetchInstagramMessages.mockRejectedValue(failure)
    await expect(
      instagramContactScanAdapter.readMessagePage({
        context: nativeContext,
        conversationId: "conv-1",
        peerId: "user-1",
        signal: signal(),
      }),
    ).rejects.toBe(failure)

    const controller = new AbortController()
    controller.abort()
    mockFetchInstagramMessages.mockClear()
    await expect(
      instagramContactScanAdapter.readMessagePage({
        context: nativeContext,
        conversationId: "conv-1",
        peerId: "user-1",
        signal: controller.signal,
      }),
    ).rejects.toThrow()
    expect(mockFetchInstagramMessages).not.toHaveBeenCalled()
  })
})
