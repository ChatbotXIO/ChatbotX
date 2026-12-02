// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByIdAndWorkspace: vi.fn(),
  upsert: vi.fn(),
  findByCode: vi.fn(),
  findFullByIdForWorkspace: vi.fn(),
  signLeaderboardViewToken: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  leaderboardRepository: { findByIdAndWorkspace: mocks.findByIdAndWorkspace },
  leaderboardViewLinkRepository: {
    upsert: mocks.upsert,
    findByCode: mocks.findByCode,
  },
  contactInboxRepository: {
    findFullByIdForWorkspace: mocks.findFullByIdForWorkspace,
  },
}))

vi.mock("@chatbotx.io/encryption/leaderboard-view-token", () => ({
  signLeaderboardViewToken: mocks.signLeaderboardViewToken,
}))

const {
  isLeaderboardViewCode,
  issueLeaderboardViewCode,
  parseLeaderboardCodeVariable,
  resolveLeaderboardCodeVariable,
  resolveLeaderboardViewCode,
} = await import("../src/leaderboard/view-link")

const DIGITS_ONLY = /^\d+$/
const leaderboard = { id: "15", workspaceId: "100", inboxId: "7" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByIdAndWorkspace.mockResolvedValue(leaderboard)
  mocks.upsert.mockImplementation(async (input: { code: string }) => input.code)
  mocks.signLeaderboardViewToken.mockResolvedValue("signed-token")
})

describe("parseLeaderboardCodeVariable", () => {
  test("reads the leaderboard id, and rejects anything that is not one", () => {
    expect(parseLeaderboardCodeVariable("leaderboard_code:15")).toBe("15")
    expect(parseLeaderboardCodeVariable(" leaderboard_code: 15 ")).toBe("15")
    expect(parseLeaderboardCodeVariable("leaderboard_code:abc")).toBeNull()
    expect(parseLeaderboardCodeVariable("coupon:15")).toBeNull()
  })
})

describe("issueLeaderboardViewCode", () => {
  test("issues a 10-character base62 code that is never all digits", async () => {
    const code = await issueLeaderboardViewCode({
      leaderboard,
      contactId: "1",
      contactInboxId: "2",
    })
    expect(isLeaderboardViewCode(code)).toBe(true)
    expect(code).not.toMatch(DIGITS_ONLY)
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        leaderboardId: "15",
        workspaceId: "100",
        contactId: "1",
        contactInboxId: "2",
      }),
    )
  })

  test("returns the stored code the upsert hands back", async () => {
    mocks.upsert.mockResolvedValue("Stored1234")
    await expect(
      issueLeaderboardViewCode({
        leaderboard,
        contactId: "1",
        contactInboxId: "2",
      }),
    ).resolves.toBe("Stored1234")
  })

  test("retries with a new code on a collision, then gives up", async () => {
    mocks.upsert.mockResolvedValueOnce(null).mockResolvedValueOnce("Second1234")
    await expect(
      issueLeaderboardViewCode({
        leaderboard,
        contactId: "1",
        contactInboxId: "2",
      }),
    ).resolves.toBe("Second1234")

    mocks.upsert.mockResolvedValue(null)
    await expect(
      issueLeaderboardViewCode({
        leaderboard,
        contactId: "1",
        contactInboxId: "2",
      }),
    ).rejects.toThrow()
  })
})

describe("resolveLeaderboardCodeVariable", () => {
  const base = {
    variable: "leaderboard_code:15",
    workspaceId: "100",
    contactId: "1",
  }

  test("fills the contact's code for the channel the message goes out on", async () => {
    mocks.upsert.mockResolvedValue("Abc1234567")
    await expect(
      resolveLeaderboardCodeVariable({ ...base, contactInboxId: "2" }),
    ).resolves.toBe("Abc1234567")
  })

  test("falls back to the leaderboard id without a channel identity", async () => {
    await expect(
      resolveLeaderboardCodeVariable({ ...base, contactInboxId: null }),
    ).resolves.toBe("15")
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("renders empty for a leaderboard outside the workspace", async () => {
    mocks.findByIdAndWorkspace.mockResolvedValue(null)
    await expect(
      resolveLeaderboardCodeVariable({ ...base, contactInboxId: "2" }),
    ).resolves.toBe("")
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})

describe("resolveLeaderboardViewCode", () => {
  const link = {
    leaderboardId: "15",
    workspaceId: "100",
    contactId: "1",
    contactInboxId: "2",
    code: "Abc1234567",
    expiresAt: new Date(Date.now() + 60_000),
  }

  test("an unknown or malformed code opens nothing", async () => {
    mocks.findByCode.mockResolvedValue(null)
    await expect(resolveLeaderboardViewCode("Abc1234567")).resolves.toBeNull()
    await expect(resolveLeaderboardViewCode("../etc")).resolves.toBeNull()
    expect(mocks.findByCode).toHaveBeenCalledTimes(1)
  })

  test("a live code signs a token for the contact inbox's current contact", async () => {
    mocks.findByCode.mockResolvedValue(link)
    mocks.findFullByIdForWorkspace.mockResolvedValue({
      id: "2",
      contactId: "9",
    })
    await expect(resolveLeaderboardViewCode("Abc1234567")).resolves.toEqual({
      leaderboardId: "15",
      viewToken: "signed-token",
    })
    expect(mocks.findFullByIdForWorkspace).toHaveBeenCalledWith({
      id: "2",
      workspaceId: "100",
    })
    expect(mocks.signLeaderboardViewToken).toHaveBeenCalledWith({
      workspaceId: "100",
      contactId: "9",
      contactInboxId: "2",
    })
  })

  test("an expired code still opens the board, without a personal bar", async () => {
    mocks.findByCode.mockResolvedValue({
      ...link,
      expiresAt: new Date(Date.now() - 1000),
    })
    await expect(resolveLeaderboardViewCode("Abc1234567")).resolves.toEqual({
      leaderboardId: "15",
      viewToken: null,
    })
    expect(mocks.signLeaderboardViewToken).not.toHaveBeenCalled()
  })
})
