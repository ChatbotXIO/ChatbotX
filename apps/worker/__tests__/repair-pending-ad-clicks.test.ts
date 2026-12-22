import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listDue: vi.fn(),
  repair: vi.fn(),
  expire: vi.fn(),
  guardChecks: [] as string[],
  blockedWorkspaces: new Set<string>(),
  warn: vi.fn(),
  stored: new Map<string, unknown>(),
}))

vi.mock("@chatbotx.io/business", () => ({
  pendingAdClickService: {
    listDue: mocks.listDue,
    repair: mocks.repair,
    expire: mocks.expire,
  },
  withBlockedOwnerGuard: async (
    workspaceId: string,
    fn: () => Promise<unknown>,
  ) => {
    mocks.guardChecks.push(workspaceId)
    return mocks.blockedWorkspaces.has(workspaceId) ? undefined : await fn()
  },
}))
vi.mock("@chatbotx.io/database/client", () => ({
  toLoggableDatabaseError: (error: unknown) => error,
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  },
  distributedStore: {
    get: (key: string) => Promise.resolve(mocks.stored.get(key) ?? null),
    put: (key: string, value: unknown) => {
      mocks.stored.set(key, value)
      return Promise.resolve()
    },
    delete: (key: string) => {
      mocks.stored.delete(key)
      return Promise.resolve()
    },
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn() },
}))

const { repairPendingAdClicks } = await import(
  "../src/schedule/handlers/repair-pending-ad-clicks"
)

const dueRow = (id: string, workspaceId = "1") => ({
  id,
  workspaceId,
  contactInboxId: `ci-${id}`,
  createdAtExact: `2026-12-01 12:00:00.${id.padStart(6, "0")}+00`,
})

describe("repairPendingAdClicks", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.blockedWorkspaces.clear()
    mocks.guardChecks.length = 0
    mocks.stored.clear()
    mocks.expire.mockResolvedValue(0)
  })

  test("repairs the due rows of a workspace together and counts the recorded ones", async () => {
    mocks.listDue.mockResolvedValueOnce([
      dueRow("1"),
      dueRow("2"),
      dueRow("3", "2"),
    ])
    mocks.repair.mockResolvedValueOnce(1).mockResolvedValueOnce(2)

    await expect(repairPendingAdClicks()).resolves.toEqual({
      recorded: 3,
      expired: 0,
    })

    expect(mocks.repair).toHaveBeenCalledTimes(2)
    expect(mocks.repair).toHaveBeenNthCalledWith(1, "1", [
      dueRow("1"),
      dueRow("2"),
    ])
    expect(mocks.repair).toHaveBeenNthCalledWith(2, "2", [dueRow("3", "2")])
  })

  test("skips the rows of a blocked owner and checks the owner once per run", async () => {
    mocks.blockedWorkspaces.add("9")
    mocks.listDue.mockResolvedValueOnce([
      dueRow("1", "9"),
      dueRow("2", "9"),
      dueRow("3", "9"),
    ])

    await repairPendingAdClicks()

    expect(mocks.repair).not.toHaveBeenCalled()
    expect(mocks.guardChecks).toEqual(["9"])
  })

  test("deletes the rows past their expiry, in bounded batches, whatever their owner", async () => {
    mocks.blockedWorkspaces.add("9")
    mocks.expire.mockResolvedValueOnce(1000).mockResolvedValueOnce(5)
    mocks.listDue.mockResolvedValueOnce([])

    await expect(repairPendingAdClicks()).resolves.toEqual({
      recorded: 0,
      expired: 1005,
    })

    expect(mocks.expire).toHaveBeenCalledTimes(2)
    expect(mocks.expire).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1000 }),
    )
  })

  test("repairs the due rows before deleting the expired ones", async () => {
    const order: string[] = []
    mocks.listDue.mockImplementationOnce(() => {
      order.push("listDue")
      return Promise.resolve([])
    })
    mocks.expire.mockImplementationOnce(() => {
      order.push("expire")
      return Promise.resolve(0)
    })

    await repairPendingAdClicks()

    expect(order).toEqual(["listDue", "expire"])
  })

  test("keeps a row whose touch write keeps failing until it expires", async () => {
    mocks.listDue.mockResolvedValueOnce([dueRow("1")])
    mocks.repair.mockRejectedValueOnce(new Error("down"))

    await repairPendingAdClicks()

    expect(mocks.warn).toHaveBeenCalledTimes(1)
    // Removal is `expire`'s job, independent of this outcome.
    expect(mocks.expire).toHaveBeenCalledTimes(1)
  })

  test("logs a failed workspace and goes on with the next one", async () => {
    mocks.listDue.mockResolvedValueOnce([dueRow("1"), dueRow("2", "2")])
    mocks.repair
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(1)

    await expect(repairPendingAdClicks()).resolves.toEqual({
      recorded: 1,
      expired: 0,
    })

    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  test("repairs a newer row after more than one page of skipped rows", async () => {
    mocks.blockedWorkspaces.add("9")
    const skippedPage = Array.from({ length: 100 }, (_, i) =>
      dueRow(String(i + 1), "9"),
    )
    mocks.listDue
      .mockResolvedValueOnce(skippedPage)
      .mockResolvedValueOnce(
        skippedPage.map((row) => ({ ...row, id: `${row.id}0` })),
      )
      .mockResolvedValueOnce([dueRow("500")])
    mocks.repair.mockResolvedValue(1)

    await expect(repairPendingAdClicks()).resolves.toEqual({
      recorded: 1,
      expired: 0,
    })

    expect(mocks.listDue).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        after: expect.objectContaining({ id: "100" }),
      }),
    )
    expect(mocks.repair).toHaveBeenCalledTimes(1)
  })

  test("pages by creation time and id through a backlog larger than one batch", async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) =>
      dueRow(String(i + 1)),
    )
    mocks.listDue.mockResolvedValueOnce(fullPage).mockResolvedValueOnce([])
    mocks.repair.mockResolvedValue(0)

    await repairPendingAdClicks()

    expect(mocks.listDue).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        after: expect.objectContaining({ id: "100" }),
      }),
    )
  })

  test("continues after the last row of the previous run and starts over at the end", async () => {
    mocks.blockedWorkspaces.add("9")
    const page = (from: number) =>
      Array.from({ length: 100 }, (_, i) => dueRow(String(from + i), "9"))
    // Run 1 spends its whole budget (20 full pages) without reaching the end.
    mocks.listDue.mockResolvedValue(page(1))
    await repairPendingAdClicks()
    expect(mocks.listDue).toHaveBeenCalledTimes(20)

    expect(
      mocks.stored.get("schedule:repair-pending-ad-clicks:cursor"),
    ).toEqual({ createdAtExact: expect.any(String), id: "100" })

    // Run 2 continues from the stored position and reaches the end.
    mocks.listDue.mockReset()
    mocks.listDue.mockResolvedValueOnce([dueRow("5000")])
    await repairPendingAdClicks()
    expect(mocks.listDue).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({ id: "100" }),
      }),
    )

    // Run 3 wraps to the start.
    mocks.listDue.mockResolvedValueOnce([])
    await repairPendingAdClicks()
    expect(mocks.listDue).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: null }),
    )
  })
})
