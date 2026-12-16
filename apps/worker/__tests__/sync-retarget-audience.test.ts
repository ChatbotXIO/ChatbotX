import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listRetargetContacts: vi.fn(),
  resolveRetargetSource: vi.fn(),
  buildFacebookAdsContext: vi.fn(),
  withTokenInvalidation: vi.fn(
    async (_ctx: unknown, run: () => Promise<unknown>) => await run(),
  ),
  findWorkspace: vi.fn(),
  withBlockedOwnerGuard: vi.fn(
    async (_workspaceId: string | undefined, fn: () => Promise<void>) =>
      await fn(),
  ),
  runAction: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  listRetargetContacts: mocks.listRetargetContacts,
  resolveRetargetSource: mocks.resolveRetargetSource,
  buildFacebookAdsContext: mocks.buildFacebookAdsContext,
  withTokenInvalidation: mocks.withTokenInvalidation,
  workspaceService: {
    findById: mocks.findWorkspace,
  },
  withBlockedOwnerGuard: mocks.withBlockedOwnerGuard,
}))

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  facebookAdsAuthSchema: {},
  classifyAdsProviderError: (error: unknown) => ({
    category:
      (error as { code?: unknown }).code === 190
        ? "tokenInvalid"
        : "permissionMissing",
  }),
  integration: { runAction: mocks.runAction },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    warn: vi.fn(),
    debug: vi.fn(),
  },
}))

const { handleSyncRetargetAudience } = await import(
  "../src/integration/handlers/ads-conversion/sync-retarget-audience"
)

const jobData = {
  workspaceId: "ws-1",
  customAudienceId: "aud-1",
  segment: "conversations" as const,
  adId: "ad-1",
  integrationWhatsappId: "iw-1",
  since: "2026-08-01T00:00:00.000Z",
  until: "2026-08-10T23:59:59.999Z",
}

const ctx = { auth: { accessToken: "token-1" }, connection: {} }

describe("handleSyncRetargetAudience", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.buildFacebookAdsContext.mockResolvedValue(ctx)
    mocks.findWorkspace.mockResolvedValue({ targetCountry: "VN" })
    mocks.runAction.mockResolvedValue({ received: 1, batches: 1 })
    mocks.resolveRetargetSource.mockResolvedValue("workingTable")
  })

  test("resolves where the audience is read from once, and every page uses it: the two sources page by different cursors", async () => {
    const page = (id: string, hasMore: boolean) => ({
      rows: [{ id, email: `${id}@example.com`, phoneNumber: null }],
      hasMore,
    })
    mocks.resolveRetargetSource
      .mockResolvedValueOnce("summary")
      .mockResolvedValue("workingTable")
    mocks.listRetargetContacts
      .mockResolvedValueOnce(page("c-1", true))
      .mockResolvedValueOnce(page("c-2", true))
      .mockResolvedValueOnce(page("c-3", false))

    await handleSyncRetargetAudience(jobData)

    expect(mocks.resolveRetargetSource).toHaveBeenCalledTimes(1)
    expect(
      mocks.listRetargetContacts.mock.calls.map((call) => call[0].source),
    ).toEqual(["summary", "summary", "summary"])
  })

  test("pages contacts and syncs accumulated contacts sequentially", async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({
      id: `ci-${index}`,
      email: `person${index}@example.com`,
      phoneNumber: null,
    }))
    mocks.listRetargetContacts
      .mockResolvedValueOnce({ rows: firstPage, hasMore: true })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "ci-501",
            email: null,
            phoneNumber: "+12025550101",
          },
        ],
        hasMore: false,
      })

    await handleSyncRetargetAudience(jobData)

    expect(mocks.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-1",
      expect.any(Function),
    )
    expect(mocks.listRetargetContacts).toHaveBeenNthCalledWith(1, {
      workspaceId: "ws-1",
      segment: "conversations",
      adId: "ad-1",
      integrationWhatsappId: "iw-1",
      since: jobData.since,
      until: jobData.until,
      afterId: undefined,
      limit: 500,
      source: "workingTable",
    })
    expect(mocks.listRetargetContacts).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ afterId: "ci-499", source: "workingTable" }),
    )
    expect(mocks.runAction).toHaveBeenCalledWith(
      "bulkSyncHashedAudienceUsers",
      expect.objectContaining({
        props: expect.objectContaining({
          customAudienceId: "aud-1",
          operation: "add",
          fallbackCountry: "VN",
          contacts: expect.arrayContaining([
            { email: "person0@example.com", phoneNumber: null },
            { email: null, phoneNumber: "+12025550101" },
          ]),
        }),
      }),
    )
  })

  test("terminal auth error marks the integration invalid and stops without throwing", async () => {
    mocks.listRetargetContacts.mockResolvedValueOnce({
      rows: [{ id: "ci-1", email: "person@example.com", phoneNumber: null }],
      hasMore: false,
    })
    mocks.runAction.mockRejectedValueOnce(
      Object.assign(new Error("token expired"), { code: 190 }),
    )

    await expect(handleSyncRetargetAudience(jobData)).resolves.toBeUndefined()

    expect(mocks.withTokenInvalidation).toHaveBeenCalledWith(
      ctx,
      expect.any(Function),
    )
    expect(mocks.loggerError).toHaveBeenCalled()
  })

  test("a context that cannot be built (missing or undecryptable auth) fails the job without running Graph calls", async () => {
    mocks.buildFacebookAdsContext.mockRejectedValueOnce(
      new Error("bad auth tag"),
    )

    await expect(handleSyncRetargetAudience(jobData)).rejects.toThrow(
      "bad auth tag",
    )
    expect(mocks.runAction).not.toHaveBeenCalled()
  })

  test("retryable provider errors throw for BullMQ retry", async () => {
    mocks.listRetargetContacts.mockResolvedValueOnce({
      rows: [{ id: "ci-1", email: "person@example.com", phoneNumber: null }],
      hasMore: false,
    })
    mocks.runAction.mockRejectedValueOnce(
      Object.assign(new Error("rate limited"), { httpStatusCode: 429 }),
    )

    await expect(handleSyncRetargetAudience(jobData)).rejects.toThrow(
      "rate limited",
    )
  })

  test("threads channel + integrationMessengerId through to listRetargetContacts (Phase 3 widening)", async () => {
    mocks.listRetargetContacts.mockResolvedValueOnce({
      rows: [{ id: "ci-1", email: "person@example.com", phoneNumber: null }],
      hasMore: false,
    })

    await handleSyncRetargetAudience({
      workspaceId: "ws-1",
      customAudienceId: "aud-1",
      segment: "conversations" as const,
      adId: null,
      channel: "messenger" as const,
      integrationMessengerId: "im-1",
      since: "2026-08-01T00:00:00.000Z",
      until: "2026-08-10T23:59:59.999Z",
    })

    expect(mocks.listRetargetContacts).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "messenger",
        integrationMessengerId: "im-1",
        integrationWhatsappId: undefined,
        source: "workingTable",
      }),
    )
  })
})
