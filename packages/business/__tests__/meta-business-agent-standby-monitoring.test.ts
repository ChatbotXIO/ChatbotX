import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  readTakeCapability: vi.fn(),
  requireTarget: vi.fn(),
  findInbox: vi.fn(),
  queueRoutingRefresh: vi.fn(),
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/meta-business-agent/runtime", () => ({
  requireTarget: mocks.requireTarget,
  findTarget: vi.fn(),
}))
vi.mock("../src/meta-business-agent/adapters", () => ({
  META_BUSINESS_AGENT_ADAPTERS: {
    whatsapp: { readTakeCapability: mocks.readTakeCapability },
  },
}))

const { readReplyMonitoring, readStandbyDeliveryMonitoring } = await import(
  "../src/meta-business-agent/reply-monitoring"
)

const NOW = new Date("2026-06-01T12:00:00Z")
const request = { workspaceId: "ws-1", inboxId: "inbox-1" }
const ports = { queueRoutingRefresh: mocks.queueRoutingRefresh }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireTarget.mockResolvedValue({ channel: "whatsapp" })
  mocks.findInbox.mockResolvedValue({ threadControlSeenAt: null })
})

describe("readStandbyDeliveryMonitoring", () => {
  test("a standby delivery proves monitoring although the stored snapshot says not standby, and queues one refresh", async () => {
    mocks.readTakeCapability.mockResolvedValue({ isStandbyGranted: false })

    await expect(
      readStandbyDeliveryMonitoring(request, ports, NOW),
    ).resolves.toBe("available")
    expect(mocks.queueRoutingRefresh).toHaveBeenCalledTimes(1)
    expect(mocks.queueRoutingRefresh).toHaveBeenCalledWith(request)
  })

  test("an agreeing snapshot queues no refresh", async () => {
    mocks.readTakeCapability.mockResolvedValue({ isStandbyGranted: true })

    await expect(
      readStandbyDeliveryMonitoring(request, ports, NOW),
    ).resolves.toBe("available")
    expect(mocks.queueRoutingRefresh).not.toHaveBeenCalled()
  })

  test("a failed refresh queue never blocks the watch", async () => {
    mocks.readTakeCapability.mockResolvedValue(null)
    mocks.queueRoutingRefresh.mockRejectedValue(new Error("redis down"))

    await expect(
      readStandbyDeliveryMonitoring(request, ports, NOW),
    ).resolves.toBe("available")
  })
})

describe("readReplyMonitoring (panel summary)", () => {
  test("still reads the stored snapshot: not granted is unavailable", async () => {
    mocks.readTakeCapability.mockResolvedValue({ isStandbyGranted: false })
    mocks.findInbox.mockResolvedValue({ threadControlSeenAt: NOW })

    await expect(readReplyMonitoring(request, NOW)).resolves.toBe("unavailable")
    expect(mocks.queueRoutingRefresh).not.toHaveBeenCalled()
  })
})

describe("readReplyMonitoring for an armed watch", () => {
  const SINCE = new Date("2026-06-01T11:55:00Z")
  const BEFORE = new Date("2026-06-01T09:00:00Z")
  const AFTER = new Date("2026-06-01T11:58:00Z")
  const run = () => readReplyMonitoring(request, NOW, SINCE)

  beforeEach(() => {
    mocks.findInbox.mockResolvedValue({ threadControlSeenAt: NOW })
  })

  test("a snapshot older than the arming evidence is stale, not a veto", async () => {
    mocks.readTakeCapability.mockResolvedValue({
      isStandbyGranted: false,
      checkedAt: BEFORE,
    })
    await expect(run()).resolves.toBe("available")
  })

  test("a snapshot checked after arming that says not standby vetoes", async () => {
    mocks.readTakeCapability.mockResolvedValue({
      isStandbyGranted: false,
      checkedAt: AFTER,
    })
    await expect(run()).resolves.toBe("unavailable")
  })

  test("a snapshot checked after arming that says standby proceeds", async () => {
    mocks.readTakeCapability.mockResolvedValue({
      isStandbyGranted: true,
      checkedAt: AFTER,
    })
    await expect(run()).resolves.toBe("available")
  })

  test("the 30-day traffic rule still applies", async () => {
    mocks.findInbox.mockResolvedValue({ threadControlSeenAt: null })
    mocks.readTakeCapability.mockResolvedValue({
      isStandbyGranted: false,
      checkedAt: BEFORE,
    })
    await expect(run()).resolves.toBe("unavailable")
  })
})
