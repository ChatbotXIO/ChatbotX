import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordRuleOccurrencesNow: vi.fn(),
  logError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  adsConversionService: {
    recordRuleOccurrencesNow: mocks.recordRuleOccurrencesNow,
  },
}))
vi.mock("@chatbotx.io/business/meta-conversions/send-error-policy", () => ({
  // The real helper waits between attempts; the contract under test is "tries a few times".
  retryFencedWrite: async <T>(write: () => Promise<T>): Promise<T> => {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await write()
      } catch (err) {
        lastError = err
      }
    }
    throw lastError
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn() },
}))

const { recordTemplateSent } = await import(
  "../src/chat/handlers/record-template-sent"
)

const input = (channel: string) => ({
  workspaceId: "ws-1",
  contactInbox: { id: "ci-1", contactId: "contact-1", channel },
  templateId: "tpl-1",
  message: { id: "msg-1", createdAt: new Date("2026-12-04T10:00:00.000Z") },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.recordRuleOccurrencesNow.mockResolvedValue(undefined)
})

describe("recordTemplateSent", () => {
  test.each([
    "whatsapp",
    "messenger",
  ])("stores the %s occurrence keyed by the sent message, with the message's own time", async (channel) => {
    await recordTemplateSent(input(channel) as never)

    expect(mocks.recordRuleOccurrencesNow).toHaveBeenCalledTimes(1)
    expect(mocks.recordRuleOccurrencesNow).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      subjects: [
        {
          contactId: "contact-1",
          contactInboxId: "ci-1",
          occurredAt: new Date("2026-12-04T10:00:00.000Z"),
          // The message id is the template send's identity: a redelivery lands on the same key.
          occurrenceId: "msg-1",
          occurrence: { type: "templateSent", templateId: "tpl-1" },
        },
      ],
    })
  })

  test("a channel without ads stores nothing and reads nothing", async () => {
    await recordTemplateSent(input("telegram") as never)

    expect(mocks.recordRuleOccurrencesNow).not.toHaveBeenCalled()
  })

  test("a transient failure is retried and the occurrence is stored", async () => {
    mocks.recordRuleOccurrencesNow
      .mockRejectedValueOnce(new Error("db blip"))
      .mockResolvedValueOnce(undefined)

    await expect(
      recordTemplateSent(input("whatsapp") as never),
    ).resolves.toBeUndefined()

    expect(mocks.recordRuleOccurrencesNow).toHaveBeenCalledTimes(2)
    expect(mocks.logError).not.toHaveBeenCalled()
  })

  test("a failure that outlasts the retries never throws (the template is already delivered) and is logged with the message id", async () => {
    mocks.recordRuleOccurrencesNow.mockRejectedValue(new Error("db down"))

    await expect(
      recordTemplateSent(input("messenger") as never),
    ).resolves.toBeUndefined()

    expect(mocks.logError).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "msg-1", templateId: "tpl-1" }),
      expect.any(String),
    )
  })
})
