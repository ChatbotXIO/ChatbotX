// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  findByCode: vi.fn(),
  targetExists: vi.fn(),
  findFullByIdForWorkspace: vi.fn(),
  signLeaderboardViewToken: vi.fn(),
  signMinigamePlayToken: vi.fn(),
  signMiniAppToken: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  shortLinkRepository: {
    upsert: mocks.upsert,
    findByCode: mocks.findByCode,
    targetExists: mocks.targetExists,
  },
  contactInboxRepository: {
    findFullByIdForWorkspace: mocks.findFullByIdForWorkspace,
  },
}))
vi.mock("@chatbotx.io/encryption/leaderboard-view-token", () => ({
  signLeaderboardViewToken: mocks.signLeaderboardViewToken,
}))
vi.mock("@chatbotx.io/encryption/minigame-play-token", () => ({
  signMinigamePlayToken: mocks.signMinigamePlayToken,
}))
vi.mock("@chatbotx.io/encryption/mini-app-token", () => ({
  signMiniAppToken: mocks.signMiniAppToken,
}))

const {
  isShortLinkCode,
  issueShortLinkCode,
  parseShortLinkVariable,
  resolveShortLinkCode,
  resolveShortLinkVariable,
} = await import("../src/short-link")

const DIGITS_ONLY = /^\d+$/
const identity = { workspaceId: "100", contactId: "1", contactInboxId: "2" }
const liveLink = {
  code: "Abc1234567",
  workspaceId: "100",
  contactId: "1",
  contactInboxId: "2",
  leaderboardId: null,
  minigameId: null,
  miniAppId: null,
  expiresAt: new Date(Date.now() + 60_000),
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.targetExists.mockResolvedValue(true)
  mocks.upsert.mockImplementation(async (input: { code: string }) => input.code)
  mocks.findFullByIdForWorkspace.mockResolvedValue({ id: "2", contactId: "9" })
  mocks.signLeaderboardViewToken.mockResolvedValue("lb-token")
  mocks.signMinigamePlayToken.mockResolvedValue("mg-token")
  mocks.signMiniAppToken.mockResolvedValue("ma-token")
})

describe("parseShortLinkVariable", () => {
  test("reads the kind and id of each tool's variable", () => {
    expect(parseShortLinkVariable("leaderboard_code:15")).toEqual({
      kind: "leaderboard",
      id: "15",
    })
    expect(parseShortLinkVariable(" minigame_code: 16 ")).toEqual({
      kind: "minigame",
      id: "16",
    })
    expect(parseShortLinkVariable("mini_app_code:17")).toEqual({
      kind: "miniApp",
      id: "17",
    })
  })

  test("rejects anything that is not a tool id", () => {
    expect(parseShortLinkVariable("minigame_code:abc")).toBeNull()
    expect(parseShortLinkVariable("coupon:15")).toBeNull()
  })
})

describe("issueShortLinkCode", () => {
  test("issues a 10-character base62 code that is never all digits", async () => {
    const code = await issueShortLinkCode({
      target: { kind: "minigame", id: "16" },
      ...identity,
    })
    expect(isShortLinkCode(code)).toBe(true)
    expect(code).not.toMatch(DIGITS_ONLY)
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: "minigame", id: "16" },
        contactInboxId: "2",
      }),
    )
  })

  test("each kind keeps its own token lifetime", async () => {
    const now = Date.now()
    await issueShortLinkCode({
      target: { kind: "minigame", id: "16" },
      ...identity,
    })
    await issueShortLinkCode({
      target: { kind: "miniApp", id: "17" },
      ...identity,
    })
    const [minigame, miniApp] = mocks.upsert.mock.calls.map(
      ([input]) => (input as { expiresAt: Date }).expiresAt.getTime() - now,
    )
    expect(minigame).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000 - 1000)
    expect(minigame).toBeLessThan(25 * 60 * 60 * 1000)
    expect(miniApp).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000 - 1000)
  })

  test("retries with a new code on a collision, then gives up", async () => {
    mocks.upsert.mockResolvedValueOnce(null).mockResolvedValueOnce("Second1234")
    await expect(
      issueShortLinkCode({
        target: { kind: "leaderboard", id: "15" },
        ...identity,
      }),
    ).resolves.toBe("Second1234")

    mocks.upsert.mockResolvedValue(null)
    await expect(
      issueShortLinkCode({
        target: { kind: "leaderboard", id: "15" },
        ...identity,
      }),
    ).rejects.toThrow()
  })
})

describe("resolveShortLinkVariable", () => {
  test("fills the contact's code", async () => {
    mocks.upsert.mockResolvedValue("Abc1234567")
    await expect(
      resolveShortLinkVariable({ variable: "minigame_code:16", ...identity }),
    ).resolves.toBe("Abc1234567")
  })

  test("leaderboard and minigame fall back to the tool id without a channel", async () => {
    await expect(
      resolveShortLinkVariable({
        variable: "minigame_code:16",
        ...identity,
        contactInboxId: null,
      }),
    ).resolves.toBe("16")
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a Mini App needs only the contact", async () => {
    mocks.upsert.mockResolvedValue("Mini123456")
    await expect(
      resolveShortLinkVariable({
        variable: "mini_app_code:17",
        ...identity,
        contactInboxId: null,
      }),
    ).resolves.toBe("Mini123456")
  })

  test("renders empty for a tool outside the workspace", async () => {
    mocks.targetExists.mockResolvedValue(false)
    await expect(
      resolveShortLinkVariable({
        variable: "leaderboard_code:15",
        ...identity,
      }),
    ).resolves.toBe("")
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})

describe("resolveShortLinkCode", () => {
  test("an unknown, malformed or other-kind code opens nothing", async () => {
    mocks.findByCode.mockResolvedValue(null)
    await expect(
      resolveShortLinkCode({ kind: "minigame", code: "Abc1234567" }),
    ).resolves.toBeNull()
    await expect(
      resolveShortLinkCode({ kind: "minigame", code: "../etc" }),
    ).resolves.toBeNull()

    mocks.findByCode.mockResolvedValue({ ...liveLink, leaderboardId: "15" })
    await expect(
      resolveShortLinkCode({ kind: "minigame", code: "Abc1234567" }),
    ).resolves.toBeNull()
  })

  test("a live minigame code signs a play token for the contact inbox's current contact", async () => {
    mocks.findByCode.mockResolvedValue({ ...liveLink, minigameId: "16" })
    await expect(
      resolveShortLinkCode({ kind: "minigame", code: "Abc1234567" }),
    ).resolves.toEqual({
      target: { kind: "minigame", id: "16" },
      token: "mg-token",
    })
    expect(mocks.signMinigamePlayToken).toHaveBeenCalledWith({
      workspaceId: "100",
      contactId: "9",
      contactInboxId: "2",
    })
  })

  test("a live Mini App code signs a contact token", async () => {
    mocks.findByCode.mockResolvedValue({
      ...liveLink,
      contactInboxId: null,
      miniAppId: "17",
    })
    await expect(
      resolveShortLinkCode({ kind: "miniApp", code: "Abc1234567" }),
    ).resolves.toEqual({
      target: { kind: "miniApp", id: "17" },
      token: "ma-token",
    })
    expect(mocks.signMiniAppToken).toHaveBeenCalledWith({
      workspaceId: "100",
      contactId: "1",
    })
  })

  test("an expired code, or a vanished channel, opens the tool without a token", async () => {
    mocks.findByCode.mockResolvedValue({
      ...liveLink,
      leaderboardId: "15",
      expiresAt: new Date(Date.now() - 1000),
    })
    await expect(
      resolveShortLinkCode({ kind: "leaderboard", code: "Abc1234567" }),
    ).resolves.toEqual({
      target: { kind: "leaderboard", id: "15" },
      token: null,
    })

    mocks.findByCode.mockResolvedValue({ ...liveLink, leaderboardId: "15" })
    mocks.findFullByIdForWorkspace.mockResolvedValue(undefined)
    await expect(
      resolveShortLinkCode({ kind: "leaderboard", code: "Abc1234567" }),
    ).resolves.toEqual({
      target: { kind: "leaderboard", id: "15" },
      token: null,
    })
    expect(mocks.signLeaderboardViewToken).not.toHaveBeenCalled()
  })
})
