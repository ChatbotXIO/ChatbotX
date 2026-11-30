import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findEligibleInboxes: vi.fn(),
  listForWorkspace: vi.fn(),
  listInboxIdsWithoutCaptionAccess: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  channelPostManagementRepository: {},
  channelPostMetricRepository: {},
  channelPostRepository: {},
  channelPostSyncRepository: {
    findEligibleInboxes: mocks.findEligibleInboxes,
    listForWorkspace: mocks.listForWorkspace,
  },
  upsertListedChannelPosts: vi.fn(),
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  LowJobAction: {},
  lowQueue: { add: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))
vi.mock("../src/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }))
vi.mock("../src/channel-post/sync-reset", () => ({
  resetChannelPostSyncAfterAuthChange: vi.fn(),
}))
vi.mock("../src/channel-post/comments.service", () => ({
  channelPostCommentsService: {},
}))
vi.mock("../src/channel-post/service", () => ({ channelPostService: {} }))
vi.mock("../src/integration-tiktok/service", () => ({
  tiktokIntegrationService: {
    listInboxIdsWithoutCaptionAccess: mocks.listInboxIdsWithoutCaptionAccess,
  },
}))

const { channelPostSyncService } = await import(
  "../src/channel-post/sync.service"
)

type InboxFixture = {
  channel: string
  id: string
  integrationId: string
  name: string
  status: "connected" | "disconnected"
  syncable: boolean
}

const inbox = (
  id: string,
  channel: string,
  overrides: Partial<InboxFixture> = {},
): InboxFixture => ({
  channel,
  id,
  integrationId: `i-${id}`,
  name: `Inbox ${id}`,
  status: "connected",
  syncable: true,
  ...overrides,
})

const syncRow = (inboxId: string, status: string, category: string | null) => ({
  inboxId,
  lastErrorCategory: category,
  status,
})

const stateOf = (
  result: Awaited<ReturnType<typeof channelPostSyncService.listConnections>>,
  channel: string,
) => result.items.find((group) => group.channel === channel)?.inboxes

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listForWorkspace.mockResolvedValue([])
  mocks.listInboxIdsWithoutCaptionAccess.mockResolvedValue([])
})

describe("channelPostSyncService.listConnections", () => {
  test("lists every post channel, an unconnected one with no inboxes", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([])

    const result = await channelPostSyncService.listConnections({
      workspaceId: "ws-1",
    })

    expect(result.items.map((group) => group.channel)).toEqual([
      "messenger",
      "instagram",
      "threads",
      "tiktok",
    ])
    expect(result.items.every((group) => group.inboxes.length === 0)).toBe(true)
    // Nothing connected: no sync rows and no TikTok grant to read.
    expect(mocks.listForWorkspace).not.toHaveBeenCalled()
    expect(mocks.listInboxIdsWithoutCaptionAccess).not.toHaveBeenCalled()
  })

  test("asks for the workspace's inboxes of every post channel once", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([])

    await channelPostSyncService.listConnections({ workspaceId: "ws-1" })

    expect(mocks.findEligibleInboxes).toHaveBeenCalledTimes(1)
    expect(mocks.findEligibleInboxes).toHaveBeenCalledWith({
      channels: ["messenger", "instagram", "threads", "tiktok"],
      workspaceId: "ws-1",
    })
  })

  test("a Meta inbox is connected, needs reauthorization after an auth failure, or is disconnected", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([
      inbox("1", "messenger"),
      inbox("2", "messenger"),
      inbox("3", "messenger", { status: "disconnected", syncable: false }),
      inbox("4", "instagram"),
      inbox("5", "threads"),
    ])
    mocks.listForWorkspace.mockResolvedValue([
      syncRow("1", "idle", null),
      syncRow("2", "failed", "auth_failed"),
      syncRow("4", "failed", "permission_denied"),
      // A transient failure is not a reason to reconnect.
      syncRow("5", "failed", "network_error"),
    ])

    const result = await channelPostSyncService.listConnections({
      workspaceId: "ws-1",
    })

    expect(stateOf(result, "messenger")).toEqual([
      { id: "1", integrationId: "i-1", name: "Inbox 1", state: "connected" },
      {
        id: "2",
        integrationId: "i-2",
        name: "Inbox 2",
        state: "needsReauthorization",
      },
      { id: "3", integrationId: "i-3", name: "Inbox 3", state: "disconnected" },
    ])
    expect(stateOf(result, "instagram")?.[0]?.state).toBe(
      "needsReauthorization",
    )
    expect(stateOf(result, "threads")?.[0]?.state).toBe("connected")
    expect(mocks.listForWorkspace).toHaveBeenCalledTimes(1)
  })

  test("a connected inbox without its integration row counts as disconnected", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([
      inbox("1", "threads", { syncable: false }),
    ])

    const result = await channelPostSyncService.listConnections({
      workspaceId: "ws-1",
    })

    expect(stateOf(result, "threads")?.[0]?.state).toBe("disconnected")
  })

  test("a TikTok inbox without the caption grant needs reauthorization, from one workspace-wide read", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([
      inbox("10", "tiktok"),
      inbox("11", "tiktok"),
      inbox("12", "tiktok"),
    ])
    mocks.listInboxIdsWithoutCaptionAccess.mockResolvedValue(["11"])
    mocks.listForWorkspace.mockResolvedValue([
      syncRow("12", "failed", "auth_failed"),
    ])

    const result = await channelPostSyncService.listConnections({
      workspaceId: "ws-1",
    })

    expect(stateOf(result, "tiktok")?.map((entry) => entry.state)).toEqual([
      "connected",
      "needsReauthorization",
      "needsReauthorization",
    ])
    expect(mocks.listInboxIdsWithoutCaptionAccess).toHaveBeenCalledTimes(1)
    expect(mocks.listInboxIdsWithoutCaptionAccess).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
  })

  test("a channel whose inboxes are all disconnected does not read its authorization", async () => {
    mocks.findEligibleInboxes.mockResolvedValue([
      inbox("10", "tiktok", { status: "disconnected", syncable: false }),
    ])

    const result = await channelPostSyncService.listConnections({
      workspaceId: "ws-1",
    })

    expect(stateOf(result, "tiktok")?.[0]?.state).toBe("disconnected")
    expect(mocks.listInboxIdsWithoutCaptionAccess).not.toHaveBeenCalled()
  })
})
