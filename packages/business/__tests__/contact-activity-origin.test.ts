import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lockFirstCustomerMessage: vi.fn(),
  loggerError: vi.fn(),
  record: vi.fn(),
  replaceActivityTypeForContact: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  lockFirstCustomerMessage: mocks.lockFirstCustomerMessage,
}))
vi.mock("../src/logger", () => ({
  logger: { error: mocks.loggerError, warn: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/contact-activity/service", () => ({
  contactActivityService: {
    record: mocks.record,
    replaceActivityTypeForContact: mocks.replaceActivityTypeForContact,
  },
}))

const { contactOriginService, isOriginCandidate } = await import(
  "../src/contact-activity/origin"
)

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds))
const savepoint = { tag: "savepoint" }
const tx = {
  tag: "tx",
  transaction: (run: (client: unknown) => Promise<unknown>) => run(savepoint),
} as never
const dm = { firstCustomerMessageAt: null, sourceId: null }

describe("isOriginCandidate", () => {
  test.each([
    ["no earlier message known", dm, at(10), true],
    [
      "later than the earliest known",
      { ...dm, firstCustomerMessageAt: at(5) },
      at(10),
      false,
    ],
    [
      "at the earliest known time",
      { ...dm, firstCustomerMessageAt: at(10) },
      at(10),
      true,
    ],
    [
      "earlier than the earliest known",
      { ...dm, firstCustomerMessageAt: at(20) },
      at(10),
      true,
    ],
    [
      "a comment conversation",
      { firstCustomerMessageAt: null, sourceId: "post_1" },
      at(10),
      false,
    ],
    [
      "an email thread",
      { firstCustomerMessageAt: null, sourceId: "email:t1" },
      at(10),
      false,
    ],
  ])("%s", (_name, conversation, when, expected) => {
    expect(isOriginCandidate(conversation, when)).toBe(expected)
  })
})

describe("contactOriginService.decide", () => {
  const decide = (
    conversation: Parameters<typeof isOriginCandidate>[0],
    when: Date,
  ) =>
    contactOriginService.decide({
      at: when,
      conversation,
      conversationId: "c1",
      tx,
      workspaceId: "9",
    })

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
  })

  afterEach(() => {
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
  })

  test("a message later than the snapshot reads nothing", async () => {
    expect(
      await decide({ ...dm, firstCustomerMessageAt: at(5) }, at(10)),
    ).toBeNull()
    expect(mocks.lockFirstCustomerMessage).not.toHaveBeenCalled()
  })

  test("a comment conversation reads nothing and never changes the origin", async () => {
    expect(
      await decide(
        { firstCustomerMessageAt: null, sourceId: "post_1" },
        at(10),
      ),
    ).toBeNull()
    expect(mocks.lockFirstCustomerMessage).not.toHaveBeenCalled()
  })

  test("the kill switch off reads nothing", async () => {
    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"

    expect(await decide(dm, at(10))).toBeNull()
    expect(mocks.lockFirstCustomerMessage).not.toHaveBeenCalled()
  })

  test.each([
    [
      "the first contact message ever merges",
      { firstCustomerMessageAt: null },
      "merge",
    ],
    [
      "a strictly earlier message replaces",
      { firstCustomerMessageAt: at(20) },
      "replace",
    ],
    ["an equal time merges", { firstCustomerMessageAt: at(10) }, "merge"],
    [
      "a later message than the stored one (stale snapshot) changes nothing",
      { firstCustomerMessageAt: at(5) },
      null,
    ],
    ["a conversation gone from the workspace changes nothing", undefined, null],
  ])("%s", async (_name, stored, expected) => {
    mocks.lockFirstCustomerMessage.mockResolvedValue(stored)

    expect(await decide(dm, at(10))).toBe(expected)
    expect(mocks.lockFirstCustomerMessage).toHaveBeenCalledWith(
      { conversationId: "c1", workspaceId: "9" },
      tx,
    )
  })
})

describe("contactOriginService.apply", () => {
  const apply = (input: {
    mode: "merge" | "replace"
    adActivity?: {
      referenceId?: string
      referenceType: "ad" | "adProvider"
      parentReferenceId?: string
    }[]
    webTouches?: {
      referenceId: string
      referenceType: "webPage" | "webParam"
    }[]
  }) =>
    contactOriginService.apply({
      adActivity: (input.adActivity ?? []).map((entry) => ({
        ...entry,
        activityType: "adClicked" as const,
        contactId: "1",
        occurredAt: at(999),
      })),
      at: at(10),
      contactId: "1",
      mode: input.mode,
      tx,
      webTouches: input.webTouches ?? [],
      workspaceId: "9",
    })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("merge records the message's ad and page touches as the origin, stamped with the message time", async () => {
    await apply({
      mode: "merge",
      adActivity: [
        {
          referenceType: "adProvider",
          parentReferenceId: "0",
          referenceId: "1",
        },
        { referenceType: "ad", referenceId: "77" },
      ],
      webTouches: [{ referenceId: "5", referenceType: "webPage" }],
    })

    expect(mocks.replaceActivityTypeForContact).not.toHaveBeenCalled()
    expect(mocks.record).toHaveBeenCalledWith({
      entries: [
        expect.objectContaining({
          activityType: "originatedFrom",
          contactId: "1",
          occurredAt: at(10),
          referenceType: "adProvider",
          referenceId: "1",
        }),
        expect.objectContaining({
          activityType: "originatedFrom",
          occurredAt: at(10),
          referenceType: "ad",
          referenceId: "77",
        }),
        expect.objectContaining({
          activityType: "originatedFrom",
          occurredAt: at(10),
          referenceType: "webPage",
          referenceId: "5",
        }),
      ],
      tx: savepoint,
      workspaceId: "9",
    })
  })

  test("merge without touches writes nothing", async () => {
    await apply({ mode: "merge" })

    expect(mocks.record).not.toHaveBeenCalled()
    expect(mocks.replaceActivityTypeForContact).not.toHaveBeenCalled()
  })

  test("replace swaps the origin even for a message without touches", async () => {
    await apply({ mode: "replace" })

    expect(mocks.replaceActivityTypeForContact).toHaveBeenCalledWith({
      activityType: "originatedFrom",
      contactId: "1",
      entries: [],
      tx: savepoint,
      workspaceId: "9",
    })
  })

  test("a failed write is logged and never thrown", async () => {
    const err = new Error("boom")
    mocks.replaceActivityTypeForContact.mockRejectedValue(err)

    await expect(apply({ mode: "replace" })).resolves.toBeUndefined()
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      expect.any(String),
    )
  })
})
