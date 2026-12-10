import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  getJob: vi.fn(),
  approvalRepo: {
    findPending: vi.fn(),
    findRunFacts: vi.fn(),
    lockOverdue: vi.fn(),
    setRunOutcome: vi.fn(),
  },
  emit: vi.fn(),
  findStudioProduct: vi.fn(),
  lockForUpdate: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  notificationQueue: { add: mocks.add, getJob: mocks.getJob },
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: object) => unknown) => await fn({}) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostApprovalRepository: mocks.approvalRepo,
  socialPostRepository: { lockForUpdate: mocks.lockForUpdate },
  socialPostSchedulingRepository: { listForSchedule: vi.fn() },
}))
vi.mock("../src/social-post-ai/studio-product", () => ({
  findStudioProduct: mocks.findStudioProduct,
}))
vi.mock("../src/social-post/approval-transitions", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/social-post/approval-transitions")
  >()),
  applyApprovalTransition: vi.fn(),
  approveInTx: vi.fn(),
}))
vi.mock("../src/social-post/schedule.service", () => ({
  socialPostScheduleService: { prepare: vi.fn() },
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { get: vi.fn() },
}))
vi.mock("../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn(),
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: mocks.warn },
}))

const {
  announcePostAwaitingApproval,
  APPROVAL_REMINDER_LEAD_MS,
  replaceApprovalReminder,
} = await import("../src/social-post/notify")
const { socialPostApprovalService } = await import(
  "../src/social-post/approval.service"
)
const {
  ALREADY_DECIDED_CODE,
  applyApprovalTransition,
  approveInTx,
  alreadyDecidedException,
} = await import("../src/social-post/approval-transitions")

const HOUR_MS = 3_600_000
const now = new Date("2026-03-10T08:00:00.000Z")
const actor = { kind: "member", userId: "u-1" } as const

beforeEach(() => {
  vi.resetAllMocks()
  mocks.add.mockResolvedValue(undefined)
})

describe("announcePostAwaitingApproval", () => {
  test("pushes once now and once as a reminder two hours before the slot, with fixed ids without a colon", async () => {
    await announcePostAwaitingApproval({
      now,
      slotAt: new Date(now.getTime() + 24 * HOUR_MS),
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })

    const calls = mocks.add.mock.calls
    expect(calls.map(([name]) => name)).toEqual([
      "notifyPostAwaitingApproval",
      "notifyPostApprovalReminder",
    ])
    expect(calls[0]?.[2]).toEqual({
      jobId: "social-post-notifyPostAwaitingApproval-p-1",
    })
    expect(calls[1]?.[2]).toEqual({
      delay: 22 * HOUR_MS,
      jobId: "social-post-notifyPostApprovalReminder-p-1",
    })
    for (const [, , options] of calls) {
      expect(options.jobId).not.toContain(":")
    }
    expect(calls[0]?.[1]).toEqual({
      data: { socialPostId: "p-1", workspaceId: "ws-1" },
      type: "notifyPostAwaitingApproval",
    })
  })

  test("a slot nearer than the reminder lead gets the first push only", async () => {
    await announcePostAwaitingApproval({
      now,
      slotAt: new Date(now.getTime() + APPROVAL_REMINDER_LEAD_MS - 1),
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })

    expect(mocks.add).toHaveBeenCalledOnce()
  })

  test("a queue failure is logged and never reaches the preparation", async () => {
    mocks.add.mockRejectedValue(new Error("redis down"))

    await expect(
      announcePostAwaitingApproval({
        now,
        slotAt: new Date(now.getTime() + 24 * HOUR_MS),
        socialPostId: "p-1",
        workspaceId: "ws-1",
      }),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledOnce()
  })
})

describe("replaceApprovalReminder", () => {
  const remove = vi.fn()
  const slotIn = (hours: number) => () =>
    Promise.resolve(new Date(now.getTime() + hours * HOUR_MS))
  const input = {
    currentSlot: slotIn(30),
    now,
    socialPostId: "p-1",
    workspaceId: "ws-1",
  }

  test("removes the reminder with the fixed id, then queues one for the new slot minus two hours", async () => {
    mocks.getJob.mockResolvedValue({ remove })

    await replaceApprovalReminder(input)

    expect(mocks.getJob).toHaveBeenCalledWith(
      "social-post-notifyPostApprovalReminder-p-1",
    )
    expect(remove).toHaveBeenCalledOnce()
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith(
      "notifyPostApprovalReminder",
      {
        data: { socialPostId: "p-1", workspaceId: "ws-1" },
        type: "notifyPostApprovalReminder",
      },
      {
        delay: 28 * HOUR_MS,
        jobId: "social-post-notifyPostApprovalReminder-p-1",
      },
    )
  })

  test("a new slot nearer than the lead leaves no reminder, and a missing job is fine", async () => {
    mocks.getJob.mockResolvedValue(undefined)

    await replaceApprovalReminder({ ...input, currentSlot: slotIn(1) })

    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a queue failure is logged and never thrown", async () => {
    mocks.getJob.mockRejectedValue(new Error("redis down"))

    await expect(replaceApprovalReminder(input)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a job that cannot be removed (it is running) is logged and the new one is still queued", async () => {
    mocks.getJob.mockResolvedValue({
      remove: vi.fn().mockRejectedValue(new Error("job is locked")),
    })

    await replaceApprovalReminder(input)

    expect(mocks.warn).toHaveBeenCalledOnce()
    expect(mocks.add).toHaveBeenCalledOnce()
  })

  test("the slot is read again after the removal, so the last write wins and a decided post gets none", async () => {
    mocks.getJob.mockResolvedValue({ remove })
    const order: string[] = []
    remove.mockImplementation(() => {
      order.push("remove")
      return Promise.resolve()
    })

    await replaceApprovalReminder({
      ...input,
      currentSlot: () => {
        order.push("read")
        return Promise.resolve(new Date(now.getTime() + 40 * HOUR_MS))
      },
    })
    expect(order).toEqual(["remove", "read"])
    expect(mocks.add.mock.calls[0]?.[2]).toMatchObject({ delay: 38 * HOUR_MS })

    mocks.add.mockClear()
    await replaceApprovalReminder({
      ...input,
      currentSlot: () => Promise.resolve(null),
    })
    expect(mocks.add).not.toHaveBeenCalled()
  })
})

describe("socialPostApprovalService", () => {
  test("approving a post that does not exist, or has no approval, is alreadyDecided", async () => {
    mocks.approvalRepo.findRunFacts.mockResolvedValue([])
    mocks.lockForUpdate.mockResolvedValue({
      approvalSlotAt: null,
      approvalState: null,
      updatedAt: now,
    })

    await expect(
      socialPostApprovalService.approve({
        actor,
        expectedUpdatedAt: now,
        socialPostId: "p-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
    expect(applyApprovalTransition).not.toHaveBeenCalled()
  })

  test("a lost transition (someone decided first) is alreadyDecided and writes no outcome", async () => {
    mocks.approvalRepo.findRunFacts.mockResolvedValue([])
    mocks.lockForUpdate.mockResolvedValue({
      approvalSlotAt: new Date(now.getTime() + HOUR_MS),
      approvalState: "pending",
      updatedAt: now,
    })
    vi.mocked(approveInTx).mockRejectedValue(alreadyDecidedException())

    await expect(
      socialPostApprovalService.approve({
        actor,
        expectedUpdatedAt: now,
        now,
        socialPostId: "p-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
    expect(mocks.approvalRepo.setRunOutcome).not.toHaveBeenCalled()
  })

  test("an unexpected error in one post of approveMany is not swallowed", async () => {
    mocks.approvalRepo.findRunFacts.mockRejectedValue(new Error("db down"))

    await expect(
      socialPostApprovalService.approveMany({
        actor,
        posts: [
          { id: "p-1", updatedAt: now },
          { id: "p-2", updatedAt: now },
        ],
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("db down")
  })

  test("refreshReminder follows the slot of a pending post and does nothing for a decided one", async () => {
    mocks.getJob.mockResolvedValue(undefined)
    mocks.approvalRepo.findPending.mockResolvedValueOnce({
      slotAt: new Date(Date.now() + 30 * HOUR_MS),
      text: "x",
    })
    await socialPostApprovalService.refreshReminder({
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })
    expect(mocks.add).toHaveBeenCalledOnce()

    mocks.add.mockClear()
    mocks.approvalRepo.findPending.mockResolvedValueOnce(null)
    await socialPostApprovalService.refreshReminder({
      socialPostId: "p-1",
      workspaceId: "ws-1",
    })
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("expireOverdue with nothing overdue moves nothing and emits nothing", async () => {
    mocks.approvalRepo.lockOverdue.mockResolvedValue([])

    await expect(
      socialPostApprovalService.expireOverdue(100, now),
    ).resolves.toBe(0)
    expect(mocks.approvalRepo.setRunOutcome).not.toHaveBeenCalled()
  })

  test("expireOverdue passes the batch limit and the clock to the locked scan and expires as the system", async () => {
    mocks.approvalRepo.lockOverdue.mockResolvedValue([
      { id: "p-1", workspaceId: "ws-1" },
      { id: "p-2", workspaceId: "ws-2" },
    ])
    vi.mocked(applyApprovalTransition).mockResolvedValueOnce(true)
    vi.mocked(applyApprovalTransition).mockResolvedValueOnce(false)

    const moved = await socialPostApprovalService.expireOverdue(50, now)

    expect(mocks.approvalRepo.lockOverdue).toHaveBeenCalledWith(
      { limit: 50, now },
      expect.anything(),
    )
    expect(applyApprovalTransition).toHaveBeenCalledWith(expect.anything(), {
      decider: { kind: "system" },
      from: "pending",
      id: "p-1",
      to: "expired",
      workspaceId: "ws-1",
    })
    expect(moved).toBe(1)
    expect(mocks.approvalRepo.setRunOutcome).toHaveBeenCalledExactlyOnceWith(
      { outcome: "expired", socialPostIds: ["p-1"], workspaceId: "ws-1" },
      expect.anything(),
    )
  })
})
