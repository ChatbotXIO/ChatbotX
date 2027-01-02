import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  list,
  requestDeletion,
  findById,
  getJobCounts,
  levels,
  info,
  warn,
  error,
} = vi.hoisted(() => ({
  list: vi.fn(),
  requestDeletion: vi.fn(),
  findById: vi.fn(),
  getJobCounts: vi.fn(),
  levels: { info: true },
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

// The classification is the real one; only the service is a stand-in.
vi.mock("@chatbotx.io/business", async () => ({
  ...(await import("../../../packages/business/src/user/anonymous-account")),
  userService: {
    listAnonymousAccounts: list,
    requestAnonymousAccountDeletion: requestDeletion,
    findById,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  quotaQueue: { getJobCounts },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info, warn, error, isLevelEnabled: () => levels.info },
}))

const { AnonymousAccountKeptError } = await import("@chatbotx.io/business")
const { removeAnonymousUsers } = await import(
  "../scripts/remove-anonymous-users"
)

const account = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  tenantId: "1",
  createdAt: new Date("2026-12-01T00:00:00Z"),
  ownedWorkspaces: 0,
  memberships: 0,
  linkedAccounts: 0,
  ownsTenant: false,
  hasQuota: false,
  ...overrides,
})

const USED = [
  account("workspace", { ownedWorkspaces: 1 }),
  account("member", { memberships: 1 }),
  account("linked", { linkedAccounts: 1 }),
  account("quota", { hasQuota: true }),
]
const OWNERS = [
  account("owner", { ownsTenant: true }),
  account("used-owner", { ownsTenant: true, ownedWorkspaces: 2 }),
]

const removedIds = () => requestDeletion.mock.calls.map(([call]) => call.userId)

describe("remove-anonymous-users", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    list.mockResolvedValue([
      account("empty-1"),
      ...USED,
      ...OWNERS,
      account("empty-2"),
    ])
    requestDeletion.mockResolvedValue({ scheduledDeletionAt: new Date() })
    getJobCounts.mockResolvedValue({ waiting: 0 })
    levels.info = true
  })

  it.each([
    { argv: [], removed: 2, keptUsed: 4 },
    { argv: ["--include-used"], removed: 6, keptUsed: 0 },
  ])("removes nothing without --apply: $argv", async ({
    argv,
    removed,
    keptUsed,
  }) => {
    await expect(removeAnonymousUsers(argv)).resolves.toMatchObject({
      apply: false,
      removed,
      keptUsed,
      keptTenantOwners: 2,
      failed: 0,
    })
    expect(requestDeletion).not.toHaveBeenCalled()
  })

  it("removes only empty accounts with --apply", async () => {
    await expect(
      removeAnonymousUsers(["--", "--apply"]),
    ).resolves.toMatchObject({
      apply: true,
      includeUsed: false,
      removed: 2,
      keptUsed: 4,
      keptTenantOwners: 2,
    })
    expect(removedIds()).toEqual(["empty-1", "empty-2"])
    // The service repeats the check, so it must know used ones are to be kept.
    expect(requestDeletion).toHaveBeenCalledWith({
      includeUsed: false,
      userId: "empty-1",
    })
  })

  it("also removes used accounts with --include-used, never a tenant owner", async () => {
    await expect(
      removeAnonymousUsers(["--apply", "--include-used"]),
    ).resolves.toMatchObject({ removed: 6, keptUsed: 0, keptTenantOwners: 2 })
    expect(removedIds()).toEqual([
      "empty-1",
      "workspace",
      "member",
      "linked",
      "quota",
      "empty-2",
    ])
    expect(requestDeletion).toHaveBeenCalledWith({
      includeUsed: true,
      userId: "workspace",
    })
  })

  it("counts an account that changed since it was listed as kept", async () => {
    list.mockResolvedValue(["a", "b", "c", "d"].map((id) => account(id)))
    requestDeletion
      .mockRejectedValueOnce(new AnonymousAccountKeptError("used"))
      .mockRejectedValueOnce(new AnonymousAccountKeptError("tenantOwner"))
      .mockRejectedValueOnce(new AnonymousAccountKeptError(undefined))

    await expect(removeAnonymousUsers(["--apply"])).resolves.toMatchObject({
      removed: 1,
      keptUsed: 1,
      keptTenantOwners: 1,
      keptChanged: 1,
      failed: 0,
    })
  })

  it("lists every kept account", async () => {
    await removeAnonymousUsers(["--apply"])

    expect(warn.mock.calls.map(([row]) => row)).toEqual([...USED, ...OWNERS])
  })

  it("continues after a failing account, then rejects", async () => {
    const err = new Error("db down")
    requestDeletion.mockRejectedValueOnce(err)

    await expect(removeAnonymousUsers(["--apply"])).rejects.toThrow(
      "1 accounts failed",
    )
    expect(removedIds()).toEqual(["empty-1", "empty-2"])
    expect(error).toHaveBeenCalledWith(
      { err, userId: "empty-1", deletionRequested: false },
      expect.any(String),
    )
    expect(info).toHaveBeenLastCalledWith(
      expect.objectContaining({ removed: 1, failed: 1 }),
      expect.any(String),
    )
  })

  it.each([
    [{ deletionRequestedAt: new Date() }, true, "after the deletion was"],
    [{ deletionRequestedAt: null }, false, "failed"],
  ])("says whether a failed deletion was committed: %j", async (user, deletionRequested, message) => {
    list.mockResolvedValue([account("a")])
    requestDeletion.mockRejectedValue(new Error("redis down"))
    findById.mockResolvedValue(user)

    await expect(removeAnonymousUsers(["--apply"])).rejects.toThrow()

    expect(findById).toHaveBeenCalledWith("a")
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ deletionRequested }),
      expect.stringContaining(message),
    )
  })

  it("continues when the failed account cannot be read either", async () => {
    requestDeletion.mockRejectedValueOnce(new Error("db down"))
    findById.mockRejectedValue(new Error("db down"))

    await expect(removeAnonymousUsers(["--apply"])).rejects.toThrow(
      "1 accounts failed",
    )
    expect(removedIds()).toEqual(["empty-1", "empty-2"])
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ deletionRequested: null }),
      expect.any(String),
    )
  })

  it("refuses --apply when info lines are dropped", async () => {
    levels.info = false

    await expect(removeAnonymousUsers(["--apply"])).rejects.toThrow("LOG_LEVEL")
    expect(list).not.toHaveBeenCalled()
  })

  it("refuses --apply when the queue does not answer in time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      getJobCounts.mockReturnValue(new Promise(() => undefined))
      const run = removeAnonymousUsers(["--apply"])
      const refused = expect(run).rejects.toThrow("does not answer")
      await vi.advanceTimersByTimeAsync(10_000)
      await refused
    } finally {
      vi.useRealTimers()
    }
    expect(requestDeletion).not.toHaveBeenCalled()
  })

  it.each([
    [["--limit", "1"], 1, 0],
    [["--apply", "--limit", "1"], 1, 1],
    [["--apply", "--limit=3", "--include-used"], 3, 3],
  ])("stops at the limit: %j", async (argv, removed, requests) => {
    await expect(removeAnonymousUsers(argv)).resolves.toMatchObject({ removed })
    expect(requestDeletion).toHaveBeenCalledTimes(requests)
  })

  it("counts a failed account toward the limit", async () => {
    requestDeletion.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      removeAnonymousUsers(["--apply", "--limit", "1"]),
    ).rejects.toThrow("1 accounts failed")
    expect(removedIds()).toEqual(["empty-1"])
  })

  it.each([
    "0",
    "-1",
    "1.5",
    "abc",
    "1e3",
    "",
  ])("rejects --limit=%s", async (value) => {
    await expect(
      removeAnonymousUsers(["--apply", `--limit=${value}`]),
    ).rejects.toThrow("positive integer")
    expect(list).not.toHaveBeenCalled()
  })

  it("asks for the next page after a full one", async () => {
    const full = Array.from({ length: 100 }, (_, i) => account(`u${i}`))
    list.mockResolvedValueOnce(full).mockResolvedValueOnce([account("last")])

    await expect(removeAnonymousUsers([])).resolves.toMatchObject({
      removed: 101,
    })
    expect(list.mock.calls).toEqual([
      [{ afterUserId: null, limit: 100 }],
      [{ afterUserId: "u99", limit: 100 }],
    ])
  })

  it.each([
    "--aply",
    "--include-use",
  ])("throws on the unknown flag %s", async (flag) => {
    await expect(removeAnonymousUsers(["--apply", flag])).rejects.toThrow()
    expect(list).not.toHaveBeenCalled()
  })
})
