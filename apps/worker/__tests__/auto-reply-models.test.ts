import { beforeEach, describe, expect, test, vi } from "vitest"

const findById = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business", () => ({ workspaceService: { findById } }))

const { autoReplyModels, orderAutoReplyModels } = await import(
  "../src/lib/ai/auto-reply-models"
)

const openai = { provider: "openai" as const, model: "own-1" }
const gemini = { provider: "gemini" as const, model: "own-2" }
const credit = { kind: "aiPlatform" as const, model: "picked" }
const defaultCredit = { kind: "aiPlatform" as const, model: "" }

const switches = (enabled: boolean, autoReply: boolean, fallback: boolean) => ({
  aiPlatformEnabled: enabled,
  aiPlatformAutoReply: autoReply,
  aiPlatformFallback: fallback,
})

beforeEach(() => vi.clearAllMocks())

describe("orderAutoReplyModels", () => {
  test("backup on: every own key first, credit last", () => {
    expect(
      orderAutoReplyModels(
        [credit, openai, gemini],
        switches(true, false, true),
      ),
    ).toEqual([openai, gemini, credit])
  })

  test("backup on: an agent without a Platform model ends with the default one", () => {
    expect(orderAutoReplyModels([openai], switches(true, false, true))).toEqual(
      [openai, defaultCredit],
    )
    expect(orderAutoReplyModels([], switches(true, false, true))).toEqual([
      defaultCredit,
    ])
  })

  test("backup off: own keys only", () => {
    expect(
      orderAutoReplyModels([credit, openai], switches(true, false, false)),
    ).toEqual([openai])
  })

  test.each([
    true,
    false,
  ])("Auto Reply on: credit first, with backup=%s", (fallback) => {
    expect(
      orderAutoReplyModels([openai, credit], switches(true, true, fallback)),
    ).toEqual([credit, openai])
  })

  test.each([
    true,
    false,
  ])("AI Platform off: no credit, with autoReply=%s and backup on", (autoReply) => {
    expect(
      orderAutoReplyModels([credit, openai], switches(false, autoReply, true)),
    ).toEqual([openai])
  })
})

test("autoReplyModels reads the workspace's current switches", async () => {
  findById.mockResolvedValue(switches(true, false, true))
  await expect(autoReplyModels("ws-1", [openai])).resolves.toEqual([
    openai,
    defaultCredit,
  ])
  expect(findById).toHaveBeenCalledWith({ id: "ws-1", fresh: true })
})
