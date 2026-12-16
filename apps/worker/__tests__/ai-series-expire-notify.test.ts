// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const sendPushNotificationsAsync = vi.fn()

vi.mock("expo-server-sdk", () => ({
  Expo: class {
    static isExpoPushToken = (token: string) => token.startsWith("Expo[")
    chunkPushNotifications = (messages: unknown[]) => [messages]
    sendPushNotificationsAsync = sendPushNotificationsAsync
  },
}))
vi.mock("../src/env", () => ({
  env: { EXPO_PUSH_ENABLED: true, EXPO_ACCESS_TOKEN: undefined },
}))

const findAwaiting = vi.fn()
const expireOverdue = vi.fn()
const listByWorkspaceId = vi.fn()
const findByUserIds = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  EXPIRE_BATCH: 100,
  hasWorkspacePermission: (permissions: Record<string, unknown>, key: string) =>
    permissions.superAdmin === true || permissions[key] === true,
  socialPostApprovalService: { expireOverdue, findAwaiting },
  workspaceMemberService: { listByWorkspaceId },
  deviceTokenService: { findByUserIds, deleteByTokens: vi.fn() },
  workspaceService: {
    find: async () => ({ language: "vi", timezone: "Asia/Ho_Chi_Minh" }),
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn() },
}))

const { expireAiSeriesApprovals } = await import(
  "../src/schedule/handlers/expire-ai-series-approvals"
)
const { notifyPostApproval } = await import(
  "../src/notification/handlers/notify-post-approval"
)

const awaitingJob = {
  data: { socialPostId: "p1", workspaceId: "ws-1" },
  type: "notifyPostAwaitingApproval",
} as const
const reminderJob = {
  ...awaitingJob,
  type: "notifyPostApprovalReminder",
} as const

beforeEach(() => {
  vi.clearAllMocks()
  findAwaiting.mockResolvedValue({
    slotAt: new Date("2026-03-11T02:00:00.000Z"),
    text: "Cà phê muối tuần này",
  })
  listByWorkspaceId.mockResolvedValue([
    {
      userId: "u-wants",
      notificationTypes: { postNeedsReview: true },
      permissions: { broadcast: true },
    },
    {
      userId: "u-no-permission",
      notificationTypes: { postNeedsReview: true },
      permissions: { broadcast: false },
    },
    {
      userId: "u-muted",
      notificationTypes: { postNeedsReview: false },
      permissions: { broadcast: true },
    },
    {
      userId: "u-old-row",
      notificationTypes: {},
      permissions: { broadcast: true },
    },
  ])
  findByUserIds.mockResolvedValue([{ token: "Expo[a]" }])
  sendPushNotificationsAsync.mockResolvedValue([{ status: "ok" }])
})

describe("expireAiSeriesApprovals", () => {
  test("runs batches until one is not full, so a backlog drains in bounded steps", async () => {
    expireOverdue
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(7)

    await expect(expireAiSeriesApprovals()).resolves.toBe(207)

    expect(expireOverdue).toHaveBeenCalledTimes(3)
    expect(expireOverdue).toHaveBeenCalledWith(100)
  })

  test("a tick never runs more than its batch cap, however large the backlog", async () => {
    expireOverdue.mockResolvedValue(100)

    await expireAiSeriesApprovals()

    expect(expireOverdue).toHaveBeenCalledTimes(20)
  })

  test("nothing overdue is one cheap call", async () => {
    expireOverdue.mockResolvedValue(0)

    await expect(expireAiSeriesApprovals()).resolves.toBe(0)

    expect(expireOverdue).toHaveBeenCalledOnce()
  })

  test("a failing batch surfaces so the cron's next tick retries it", async () => {
    expireOverdue.mockRejectedValue(new Error("db down"))

    await expect(expireAiSeriesApprovals()).rejects.toThrow("db down")
  })
})

describe("notifyPostApproval", () => {
  test("pushes only to members with Post needs review on and the Posts permission", async () => {
    await notifyPostApproval(awaitingJob)

    expect(findByUserIds).toHaveBeenCalledWith({ userIds: ["u-wants"] })
    const [[message]] = sendPushNotificationsAsync.mock.calls[0] as [
      Array<{ title: string; body: string; data: object }>,
    ]
    expect(message.title).toBe("Một bài đăng cần bạn xem lại")
    expect(message.body).toBe("Cà phê muối tuần này")
    expect(message.data).toEqual({ socialPostId: "p1", workspaceId: "ws-1" })
  })

  test("the reminder names the slot in the workspace's time zone", async () => {
    await notifyPostApproval(reminderJob)

    const [[message]] = sendPushNotificationsAsync.mock.calls[0] as [
      Array<{ body: string }>,
    ]
    // 02:00 UTC is 09:00 in Ho Chi Minh City.
    expect(message.body).toContain("09:00")
    expect(message.body).toContain("Cà phê muối tuần này")
  })

  test.each([
    awaitingJob,
    reminderJob,
  ])("a post that was decided, expired or deleted sends nothing (%s)", async (job) => {
    findAwaiting.mockResolvedValue(null)

    await notifyPostApproval(job)

    expect(findByUserIds).not.toHaveBeenCalled()
    expect(sendPushNotificationsAsync).not.toHaveBeenCalled()
  })
})
