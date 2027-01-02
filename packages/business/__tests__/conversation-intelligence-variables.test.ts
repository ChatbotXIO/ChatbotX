import type { MessageModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({
  settings: vi.fn(),
  latestAnalyzed: vi.fn(),
  findManyForIntelligence: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    settings: m.settings,
    latestAnalyzed: m.latestAnalyzed,
  },
  customerIssueRepository: {},
}))
vi.mock("../src/message/service", () => ({
  messageService: { findManyForIntelligence: m.findManyForIntelligence },
}))

import { sourceOf } from "../src/conversation-intelligence/policy"
import { conversationIntelligenceService as service } from "../src/conversation-intelligence/service"
import { intelligenceOutcomeLabel } from "../src/conversation-intelligence/variable-labels"

const at = new Date("2026-12-31T04:57:00Z")
const message = {
  id: "4",
  workspaceId: "1",
  conversationId: "2",
  contactInboxId: "5",
  createdAt: at,
  type: "message",
  messageType: "incoming",
  senderType: "contact",
  text: "Đổi size M sang L được không?",
  deletedAt: null,
  sendError: null,
} as MessageModel
const input = { workspaceId: "1", contactId: "9", conversationId: "2" }

async function analyzed(summary = "Khách muốn đổi size [m1].") {
  return {
    episode: { id: "3", workspaceId: "1", conversationId: "2" },
    analysis: {
      id: "7",
      sources: [await sourceOf(message, at.toISOString())],
      output: {
        title: "Đổi size",
        summary,
        refs: ["m1"],
        outcome: "WAITING_BUSINESS",
        priority: "MEDIUM",
        nextAction: "Gửi mã vận đơn mới (m1)",
        intents: [
          {
            label: "Đổi hàng",
            description: "",
            outcome: "WAITING_BUSINESS",
            refs: ["m1"],
          },
          {
            label: "Hỏi giá",
            description: "",
            outcome: "RESOLVED",
            refs: ["m1"],
          },
        ],
      },
    },
  }
}

describe("conversationIntelligenceService.variableValues", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    m.settings.mockResolvedValue({ enabled: true })
    m.findManyForIntelligence.mockResolvedValue([message])
  })

  test("returns the latest analysis without message ids", async () => {
    m.latestAnalyzed.mockResolvedValue(await analyzed())

    await expect(service.variableValues(input)).resolves.toEqual({
      summary: "Khách muốn đổi size.",
      nextAction: "Gửi mã vận đơn mới",
      outcome: "WAITING_BUSINESS",
      intents: ["Đổi hàng", "Hỏi giá"],
    })
    expect(m.latestAnalyzed).toHaveBeenCalledWith(input)
  })

  test("is empty while the feature is off", async () => {
    m.settings.mockResolvedValue({ enabled: false })

    await expect(service.variableValues(input)).resolves.toBeNull()
    expect(m.latestAnalyzed).not.toHaveBeenCalled()
  })

  test("is empty before any analysis", async () => {
    m.latestAnalyzed.mockResolvedValue(null)

    await expect(service.variableValues(input)).resolves.toBeNull()
  })

  test("is empty once a cited message changed", async () => {
    m.latestAnalyzed.mockResolvedValue(await analyzed())
    m.findManyForIntelligence.mockResolvedValue([
      { ...message, text: "Edited text" },
    ])

    await expect(service.variableValues(input)).resolves.toBeNull()
  })
})

describe("intelligenceOutcomeLabel", () => {
  test("follows the workspace language, English otherwise", () => {
    expect(intelligenceOutcomeLabel("vi", "PARTIALLY_RESOLVED")).toBe(
      "Đã giải quyết một phần",
    )
    expect(intelligenceOutcomeLabel("vi-VN", "RESOLVED")).toBe("Đã giải quyết")
    expect(intelligenceOutcomeLabel("fr", "UNRESOLVED")).toBe("Unresolved")
    expect(intelligenceOutcomeLabel(null, "WAITING_CUSTOMER")).toBe(
      "Waiting Customer",
    )
  })
})
