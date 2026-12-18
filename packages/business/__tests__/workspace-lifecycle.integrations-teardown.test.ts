import { describe, expect, test, vi } from "vitest"

/** Workspace teardown disconnects the TikTok Ads integration, so its non-expiring token is revoked. */

const loggerMock = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

const tiktokDisconnect = vi.fn()
const listWithIntegrationsByWorkspaceMock = vi.fn()
const disconnectInboxMock = vi.fn()
const findByInboxIdMock = vi.fn()
const connectionTransitionMock = vi.fn()

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  db: {},
  eq: vi.fn((column: unknown, value: unknown) => ({ eq: [column, value] })),
  inArray: vi.fn((column: unknown, values: unknown) => ({
    inArray: [column, values],
  })),
  liftDecompressionLimit: vi.fn(),
  sql: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  coexistSyncRunRepository: {
    cancelActiveContactScanRuns: vi.fn(),
    lockIntegration: vi.fn(),
  },
  contactSyncRunRepository: { cancelForInbox: vi.fn() },
  connectionRepository: { findByInboxId: findByInboxIdMock },
  LIVE_RUN_STATUSES: [],
  PULL_CLAIMABLE_STATUSES: [],
}))

vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { transition: connectionTransitionMock },
}))

vi.mock("@chatbotx.io/sequence-scheduler/dispatch-cancel", () => ({
  cancelPendingDispatchesForWorkspace: vi.fn().mockResolvedValue([]),
  removeDispatchesFromSchedule: vi.fn(),
}))

vi.mock("../src/base.service", () => ({
  BaseService: class {},
}))

vi.mock("../src/workspace-lifecycle/campaign-cleanup", () => ({
  cancelInFlightBroadcastsForWorkspace: vi.fn(),
  completeActiveSequenceEnrollmentsForWorkspace: vi.fn(),
}))

vi.mock("../src/workspace-lifecycle/smart-delay-cleanup", () => ({
  cancelSmartDelaysForWorkspace: vi.fn(),
}))

vi.mock("../src/inbox/service", () => ({
  inboxService: {
    disconnect: disconnectInboxMock,
    listWithIntegrationsByWorkspace: listWithIntegrationsByWorkspaceMock,
  },
}))

vi.mock("../src/coexist/service", () => ({
  coexistService: {
    tearDownForIntegration: vi.fn(),
  },
}))

vi.mock("../src/logger", () => ({
  logger: loggerMock,
}))

vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: { disconnect: tiktokDisconnect },
}))

describe("disconnectWorkspaceIntegrations", () => {
  test("disconnects the TikTok Ads integration of the workspace", async () => {
    const { workspaceLifecycleService } = await import(
      "../src/workspace-lifecycle/service"
    )

    await workspaceLifecycleService.disconnectWorkspaceIntegrations("w1")

    expect(tiktokDisconnect).toHaveBeenCalledWith("w1")
  })
})
