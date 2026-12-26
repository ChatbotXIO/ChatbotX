import type { AdAccountBlocker } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getDetails: vi.fn(),
  resolveSources: vi.fn(),
  findAccount: vi.fn(),
}))

vi.mock("../src/messaging-ads/account-details", () => ({
  getMessagingAdAccountDetailsWithBlocker: mocks.getDetails,
}))
vi.mock("../src/ads-analytics/reporting-sources", () => ({
  resolveReportingSources: mocks.resolveSources,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsAttentionReadRepository: { findAccountForCheck: mocks.findAccount },
}))

const { checkAdAccount } = await import("../src/ads-attention/account-check")

const WORKSPACE_ID = "11"

const metaDetails = (blocker: AdAccountBlocker | null, accountStatus = 1) => ({
  id: "act_1",
  currency: "USD",
  timezoneName: "UTC",
  accountStatus,
  blocker,
})

const channelRef = (id: string) => ({
  kind: "channel",
  id,
  workspaceId: WORKSPACE_ID,
  channel: "messenger",
  integrationId: id,
})

const sourcesListing = (
  refs: { kind: "workspace" | "channel"; id: string; integrationId?: string }[],
  otherChannels: {
    unread?: string[]
    /** Healthy channel lists cut at the row bound (candidates that are not verified). */
    truncated?: string[]
  } = {},
) => ({
  listedSourcesFor: (adAccountId: string) =>
    adAccountId === "act_1"
      ? refs.map((ref) =>
          ref.kind === "channel"
            ? {
                kind: "channel",
                id: ref.id,
                workspaceId: WORKSPACE_ID,
                channel: "messenger",
                integrationId: ref.integrationId,
              }
            : { kind: "workspace", id: ref.id, workspaceId: WORKSPACE_ID },
        )
      : [],
  verifiedSources: [],
  unreadSources: (otherChannels.unread ?? []).map((id) => ({
    ref: channelRef(id),
    isBlocked: false,
  })),
  candidatesFor: () => (otherChannels.truncated ?? []).map(channelRef),
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("checkAdAccount, Meta", () => {
  test("reads through the given connection and returns the wizard's blocker", async () => {
    mocks.getDetails.mockResolvedValue(metaDetails("noPaymentMethod"))

    const result = await checkAdAccount({
      workspaceId: WORKSPACE_ID,
      network: "meta",
      adAccountId: "act_1",
      channel: "instagram",
      integrationId: "42",
      forceRefresh: true,
    })

    expect(mocks.getDetails).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      channel: "instagram",
      integrationId: "42",
      adAccountId: "act_1",
      forceRefresh: true,
    })
    expect(mocks.resolveSources).not.toHaveBeenCalled()
    expect(result).toEqual({
      network: "meta",
      adAccountId: "act_1",
      ready: false,
      checkedBy: "liveRead",
      accountStatus: "1",
      connection: { channel: "instagram", integrationId: "42" },
      blockers: [{ reason: "noPaymentMethod", fixUrl: null }],
    })
  })

  test("without a connection, uses the first channel connection that lists the account (not the workspace one)", async () => {
    mocks.resolveSources.mockResolvedValue(
      sourcesListing([
        { kind: "workspace", id: "w1" },
        { kind: "channel", id: "c1", integrationId: "77" },
        { kind: "channel", id: "c2", integrationId: "88" },
      ]),
    )
    mocks.getDetails.mockResolvedValue(metaDetails(null))

    const result = await checkAdAccount({
      workspaceId: WORKSPACE_ID,
      network: "meta",
      adAccountId: "act_1",
      forceRefresh: false,
    })

    expect(mocks.resolveSources).toHaveBeenCalledWith(WORKSPACE_ID, {
      includeUnselected: true,
    })
    expect(mocks.getDetails).toHaveBeenCalledWith(
      expect.objectContaining({ integrationId: "77", forceRefresh: false }),
    )
    expect(result).toMatchObject({
      ready: true,
      blockers: [],
      connection: { channel: "messenger", integrationId: "77" },
    })
  })

  test("no channel connection lists the account: adAccountNoConnection, nothing read", async () => {
    mocks.resolveSources.mockResolvedValue(
      sourcesListing([{ kind: "workspace", id: "w1" }]),
    )

    await expect(
      checkAdAccount({
        workspaceId: WORKSPACE_ID,
        network: "meta",
        adAccountId: "act_1",
        forceRefresh: false,
      }),
    ).rejects.toMatchObject({
      code: "adAccountNoConnection",
      httpStatusCode: 409,
    })
    expect(mocks.getDetails).not.toHaveBeenCalled()
  })

  test.each([
    ["failed now (timeout, throttle)", { unread: ["c9"] }],
    ["cut at the row bound", { truncated: ["c9"] }],
  ] as const)("a channel list that was %s is a retryable adAccountListUnavailable, never adAccountNoConnection", async (_case, otherChannels) => {
    mocks.resolveSources.mockResolvedValue(
      sourcesListing([{ kind: "workspace", id: "w1" }], {
        unread: [...(otherChannels.unread ?? [])],
        truncated: [...(otherChannels.truncated ?? [])],
      }),
    )

    await expect(
      checkAdAccount({
        workspaceId: WORKSPACE_ID,
        network: "meta",
        adAccountId: "act_1",
        forceRefresh: false,
      }),
    ).rejects.toMatchObject({
      code: "adAccountListUnavailable",
      httpStatusCode: 503,
    })
    expect(mocks.getDetails).not.toHaveBeenCalled()
  })

  test.each([
    ["meta", "act_1/../me"],
    ["meta", "1234"],
    ["google", "act_1"],
    ["tiktok", "12a"],
  ] as const)("%s ad account id %j is refused before any read or lookup", async (network, adAccountId) => {
    await expect(
      checkAdAccount({
        workspaceId: WORKSPACE_ID,
        network,
        adAccountId,
        channel: "messenger",
        integrationId: "77",
        forceRefresh: false,
      }),
    ).rejects.toMatchObject({ code: "invalidAdAccountId", httpStatusCode: 400 })
    expect(mocks.getDetails).not.toHaveBeenCalled()
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })

  test("a channel without an integration id (or the reverse) is refused before any read", async () => {
    await expect(
      checkAdAccount({
        workspaceId: WORKSPACE_ID,
        network: "meta",
        adAccountId: "act_1",
        channel: "messenger",
        forceRefresh: false,
      }),
    ).rejects.toMatchObject({ code: "adAccountConnectionIncomplete" })
    expect(mocks.getDetails).not.toHaveBeenCalled()
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })
})

describe("checkAdAccount, stored state (Google, TikTok)", () => {
  const check = (network: "google" | "tiktok") =>
    checkAdAccount({
      workspaceId: WORKSPACE_ID,
      network,
      adAccountId: "123",
      forceRefresh: true,
    })

  test("a Google account the rules call unavailable is blocked; no network read", async () => {
    mocks.findAccount.mockResolvedValue({
      lifecycle: "active",
      providerStatus: "SUSPENDED",
      isTombstoned: false,
    })

    expect(await check("google")).toEqual({
      network: "google",
      adAccountId: "123",
      ready: false,
      checkedBy: "storedState",
      accountStatus: "SUSPENDED",
      connection: null,
      blockers: [{ reason: "unavailable", fixUrl: null }],
    })
    expect(mocks.findAccount).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      network: "google",
      adAccountKey: "123",
    })
    expect(mocks.getDetails).not.toHaveBeenCalled()
  })

  test("an enabled Google account is unknown (no payment or permission signal), never ready", async () => {
    mocks.findAccount.mockResolvedValue({
      lifecycle: "active",
      providerStatus: "ENABLED",
      isTombstoned: false,
    })

    expect(await check("google")).toMatchObject({ ready: null, blockers: [] })
  })

  test("TikTok statuses are not judged while its rules are off", async () => {
    mocks.findAccount.mockResolvedValue({
      lifecycle: "active",
      providerStatus: "STATUS_DISABLE",
      isTombstoned: false,
    })

    expect(await check("tiktok")).toMatchObject({ ready: null, blockers: [] })
  })

  test("access lost blocks on any network without a live read", async () => {
    mocks.findAccount.mockResolvedValue({
      lifecycle: "accessLost",
      providerStatus: "ENABLED",
      isTombstoned: false,
    })

    expect(await check("tiktok")).toMatchObject({
      ready: false,
      blockers: [{ reason: "accessLost", fixUrl: null }],
    })
  })

  test.each([
    ["missing", null],
    [
      "deleted",
      { lifecycle: "deleted", providerStatus: "ENABLED", isTombstoned: false },
    ],
    [
      "tombstoned",
      { lifecycle: "active", providerStatus: "ENABLED", isTombstoned: true },
    ],
  ])("a %s account is adAccountNotSynced", async (_label, row) => {
    mocks.findAccount.mockResolvedValue(row)

    await expect(check("google")).rejects.toMatchObject({
      code: "adAccountNotSynced",
      httpStatusCode: 404,
    })
  })
})
