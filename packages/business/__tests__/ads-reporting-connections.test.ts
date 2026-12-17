import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveSources: vi.fn(),
  loadWorkspace: vi.fn(),
  loadChannels: vi.fn(),
  health: vi.fn(),
  listChannels: vi.fn(),
  googleSetup: vi.fn(),
  hiddenFeatures: vi.fn(),
  findWorkspace: vi.fn(),
}))

vi.mock("../src/ads-analytics/reporting-sources", () => ({
  resolveReportingSources: mocks.resolveSources,
  loadWorkspaceSource: mocks.loadWorkspace,
  loadChannelSources: mocks.loadChannels,
  storedHealth: mocks.health,
  channelIntegrationLabel: (
    _channel: string,
    fields: { name?: string | null },
  ) => fields.name ?? null,
}))
vi.mock("../src/channel-integration/service", () => ({
  channelIntegrationService: { list: mocks.listChannels },
}))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { resolveHiddenFeatures: mocks.hiddenFeatures },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: { getPublicSetup: mocks.googleSetup },
}))

import {
  listConnectionStatuses,
  listReportingAdAccounts,
} from "../src/ads-analytics/reporting-connections"

const workspaceSource = (auth = "ok") => ({
  ref: { kind: "workspace", id: "1", workspaceId: "w" },
  label: null,
  status: "active",
  auth,
})
const channelSource = (id: string, channel: string, auth = "ok") => ({
  ref: {
    kind: "channel",
    id,
    workspaceId: "w",
    channel,
    integrationId: `i${id}`,
  },
  label: `Label ${id}`,
  status: "active",
  auth,
})

const integration = (id: string, channel: string, adsEligible = true) => ({
  id,
  channel,
  inboxId: `inbox-${id}`,
  name: `Page ${id}`,
  adsEligible,
})

beforeEach(() => {
  mocks.findWorkspace.mockReset().mockResolvedValue({ tenantId: "tenant-1" })
  mocks.hiddenFeatures.mockReset().mockResolvedValue(new Set())
  mocks.loadWorkspace.mockReset().mockResolvedValue(workspaceSource())
  mocks.loadChannels
    .mockReset()
    .mockResolvedValue([
      channelSource("2", "messenger"),
      channelSource("3", "whatsapp", "expired"),
    ])
  mocks.health
    .mockReset()
    .mockImplementation((source: { auth: string }) =>
      Promise.resolve(source.auth === "ok" ? "connected" : "reconnectRequired"),
    )
  mocks.listChannels.mockReset().mockImplementation(({ channel }) =>
    Promise.resolve(
      {
        messenger: [integration("i2", "messenger")],
        instagram: [
          integration("g1", "instagram"),
          integration("g2", "instagram", false),
        ],
        whatsapp: [
          integration("i3", "whatsapp"),
          integration("w1", "whatsapp"),
        ],
      }[channel as "messenger"],
    ),
  )
  mocks.googleSetup.mockReset().mockResolvedValue({
    connected: true,
    readiness: "ready",
    descriptiveName: "Acme",
    customerId: "123",
  })
})

describe("listConnectionStatuses", () => {
  test("lists every kind, invalid and expired connections included", async () => {
    const { items } = await listConnectionStatuses({ workspaceId: "w" })

    expect(items.map((item) => [item.kind, item.status])).toEqual([
      ["adsWide", "connected"],
      ["clickToMessage", "reconnectRequired"],
      ["clickToMessage", "notConnected"],
      ["clickToMessage", "connected"],
      ["clickToMessage", "notConnected"],
      ["clickToMessage", "unsupported"],
      ["googleAds", "connected"],
    ])
    expect(items[1]).toEqual({
      kind: "clickToMessage",
      network: "meta",
      channel: "whatsapp",
      integrationId: "i3",
      inboxId: "inbox-i3",
      label: "Page i3",
      status: "reconnectRequired",
    })
    expect(items.at(-1)).toEqual({
      kind: "googleAds",
      network: "google",
      label: "Acme",
      status: "connected",
    })
  })

  test("reads each kind once, never per item", async () => {
    await listConnectionStatuses({ workspaceId: "w" })

    expect(mocks.loadWorkspace).toHaveBeenCalledTimes(1)
    expect(mocks.loadChannels).toHaveBeenCalledTimes(1)
    expect(mocks.googleSetup).toHaveBeenCalledTimes(1)
    // One read per channel table, however many integrations there are.
    expect(mocks.listChannels).toHaveBeenCalledTimes(3)
    expect(mocks.resolveSources).not.toHaveBeenCalled()
  })

  test("reports workspace-level kinds as notConnected when nothing is stored", async () => {
    mocks.loadWorkspace.mockResolvedValue(null)
    mocks.googleSetup.mockResolvedValue({ connected: false })

    const { items } = await listConnectionStatuses({ workspaceId: "w" })

    expect(items).toContainEqual({
      kind: "adsWide",
      network: "meta",
      label: null,
      status: "notConnected",
    })
    expect(items).toContainEqual({
      kind: "googleAds",
      network: "google",
      label: null,
      status: "notConnected",
    })
  })

  test("a Google grant that lapsed needs a reconnect; an unfinished setup does not", async () => {
    mocks.googleSetup.mockResolvedValue({
      connected: true,
      readiness: "needs_reauth",
      descriptiveName: null,
      customerId: "123",
    })
    const lapsed = await listConnectionStatuses({ workspaceId: "w" })
    mocks.googleSetup.mockResolvedValue({
      connected: true,
      readiness: "setup_incomplete",
      descriptiveName: null,
      customerId: "123",
    })
    const incomplete = await listConnectionStatuses({ workspaceId: "w" })

    expect(lapsed.items.at(-1)).toMatchObject({
      label: "123",
      status: "reconnectRequired",
    })
    expect(incomplete.items.at(-1)).toMatchObject({ status: "connected" })
  })

  test("hidden features resolve through the workspace's own tenant", async () => {
    await listConnectionStatuses({ workspaceId: "w" })

    expect(mocks.findWorkspace).toHaveBeenCalledWith({ id: "w" })
    expect(mocks.hiddenFeatures).toHaveBeenCalledWith({
      tenantId: "tenant-1",
    })
  })

  test("ads.meta and ads.google leave nothing and read nothing", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.meta", "ads.google"]))

    const { items } = await listConnectionStatuses({ workspaceId: "w" })

    expect(items).toEqual([])
    expect(mocks.googleSetup).not.toHaveBeenCalled()
    expect(mocks.loadWorkspace).not.toHaveBeenCalled()
    expect(mocks.loadChannels).not.toHaveBeenCalled()
  })

  test("ads.google alone omits Google and keeps the Meta kinds", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.google"]))

    const { items } = await listConnectionStatuses({ workspaceId: "w" })

    expect(items.map((item) => item.kind)).not.toContain("googleAds")
    expect(items.map((item) => item.kind)).toContain("adsWide")
    expect(mocks.googleSetup).not.toHaveBeenCalled()
  })

  test("ads hides every kind and reads nothing", async () => {
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads"]))

    const { items } = await listConnectionStatuses({ workspaceId: "w" })

    expect(items).toEqual([])
    expect(mocks.loadWorkspace).not.toHaveBeenCalled()
    expect(mocks.loadChannels).not.toHaveBeenCalled()
    expect(mocks.googleSetup).not.toHaveBeenCalled()
  })
})

describe("listReportingAdAccounts", () => {
  test("maps accounts, completeness and sources from the resolved sources", async () => {
    const sources = [
      { kind: "workspace", label: null, health: "connected" },
      {
        kind: "channel",
        channel: "messenger",
        integrationId: "i2",
        label: "Page",
        health: "reconnectRequired",
      },
    ]
    mocks.resolveSources.mockResolvedValue({
      accounts: [
        {
          id: "act_1",
          name: "Acme",
          currency: "USD",
          timezone: "UTC",
          accountStatus: "pendingReview",
          providerStatus: 7,
        },
      ],
      accountsComplete: false,
      sources,
      sourcesFingerprint: "fp",
      candidatesFor: () => [],
    })

    await expect(
      listReportingAdAccounts({ workspaceId: "w" }),
    ).resolves.toEqual({
      data: [
        {
          id: "act_1",
          name: "Acme",
          network: "meta",
          currency: "USD",
          timezone: "UTC",
          status: "pendingReview",
          providerStatus: 7,
        },
      ],
      complete: false,
      sources,
    })
  })
})
