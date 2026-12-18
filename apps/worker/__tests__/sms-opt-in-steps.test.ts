import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  setSmsOptIn: vi.fn().mockResolvedValue({ previous: false, current: true }),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactCustomFieldService: {},
  contactNoteService: {},
  contactService: { setSmsOptIn: mocks.setSmsOptIn },
  tagService: {},
}))
vi.mock("@chatbotx.io/business/contact-sequence", () => ({
  contactSequenceService: {},
}))
vi.mock("@chatbotx.io/business/leaderboard", () => ({
  leaderboardScoringService: {},
}))
vi.mock("@chatbotx.io/events", () => ({ emitContactUnsubscribed: vi.fn() }))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const { optInSms, optOutSms } = await import(
  "../src/integration/handlers/contact"
)

const props = (stepType: string) =>
  ({
    conversation: { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" },
    contactInbox: { id: "ci-1", channel: "sms", contactId: "c-1" },
    step: { id: "1", stepType },
  }) as never

describe("SMS opt-in steps", () => {
  beforeEach(() => vi.clearAllMocks())

  test("optInSms calls setSmsOptIn (value true, source flowStep)", async () => {
    await optInSms(props("optInSms"))
    expect(mocks.setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "c-1",
      value: true,
      source: "flowStep",
    })
  })

  test("optOutSms calls setSmsOptIn (value false, source flowStep)", async () => {
    await optOutSms(props("optOutSms"))
    expect(mocks.setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "c-1",
      value: false,
      source: "flowStep",
    })
  })
})
