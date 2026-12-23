import { beforeEach, describe, expect, it, vi } from "vitest"

const { list, clear, info, warn } = vi.hoisted(() => ({
  list: vi.fn(),
  clear: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  userQuotaService: {
    listUncappedBotMessageRows: list,
    clearUncappedBotMessages: clear,
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info, warn, error: vi.fn() },
}))

const { clearUncappedBotMessageRows } = await import(
  "../scripts/clear-uncapped-bot-messages"
)

const row = (userId: string, botMessagesTopUpGranted = 0) => ({
  userId,
  botMessagesUsed: 5,
  botMessagesTopUpGranted,
})

describe("clear-uncapped-bot-messages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    list.mockResolvedValue([row("a"), row("b", 10)])
    clear.mockResolvedValue(true)
  })

  it("writes nothing without --apply", async () => {
    await expect(clearUncappedBotMessageRows([])).resolves.toEqual({
      apply: false,
      cleared: 1,
      withPack: 1,
    })
    expect(clear).not.toHaveBeenCalled()
  })

  it("clears only rows without a pack with --apply", async () => {
    await expect(
      clearUncappedBotMessageRows(["--", "--apply"]),
    ).resolves.toEqual({ apply: true, cleared: 1, withPack: 1 })
    expect(clear).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledWith("a")
  })

  it("logs the old count before it clears the row", async () => {
    clear.mockRejectedValue(new Error("redis down"))

    await expect(clearUncappedBotMessageRows(["--apply"])).rejects.toThrow(
      "redis down",
    )
    expect(info).toHaveBeenCalledWith(row("a"), expect.any(String))
  })

  it("asks for the next page after a full one", async () => {
    const full = Array.from({ length: 500 }, (_, i) => row(`u${i}`))
    list.mockResolvedValueOnce(full).mockResolvedValueOnce([])

    await clearUncappedBotMessageRows([])

    expect(list).toHaveBeenLastCalledWith({ afterUserId: "u499", limit: 500 })
    expect(list).toHaveBeenCalledTimes(2)
  })

  it("throws on an unknown flag", async () => {
    await expect(clearUncappedBotMessageRows(["--aply"])).rejects.toThrow()
    expect(list).not.toHaveBeenCalled()
  })
})
