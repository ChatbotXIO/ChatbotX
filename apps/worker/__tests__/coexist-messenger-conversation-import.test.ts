import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  fetchConvMessages: vi.fn(),
  bulkImportMessages: vi.fn(),
  recordActivity: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactActivityService: { record: mocks.recordActivity },
}))

// The importer moved to `@chatbotx.io/channel-registry/coexist/`; mock the
// modules it imports at their new homes.
vi.mock("@chatbotx.io/channel-registry/coexist/messenger-helpers", () => ({
  fetchConvMessages: mocks.fetchConvMessages,
}))
vi.mock("@chatbotx.io/business/coexist/historical-message-import", () => ({
  earlierOf: (a: Date | null, b: Date | null): Date | null => {
    if (!(a && b)) {
      return a ?? b
    }
    return a < b ? a : b
  },
  bulkImportMessages: mocks.bulkImportMessages,
  maxNumericId: (a: string | null, b: string | null) => {
    if (a === null || b === null) {
      return a ?? b
    }
    return BigInt(a) < BigInt(b) ? b : a
  },
}))

const { emptyTally, importMessengerConversation } = await import(
  "../src/integration/handlers/coexist/messenger-conversation-import"
)

const input = (tally = emptyTally()) => ({
  workspaceId: "ws-1",
  runId: "run-1",
  inboxId: "inbox-1",
  conversationId: "t_1",
  link: { contactInboxId: "ci", contactId: "c", conversationId: "conv" },
  cutoff: new Date(0),
  ceiling: null,
  pageId: "page",
  accessToken: "token",
  version: undefined,
  defaultCountry: null,
  aiReadsSyncedHistory: false,
  applyBucThrottle: vi.fn(),
  respectPause: () => Promise.resolve(),
  idFactory: (() => "id") as never,
  tally,
})

const written = (importedMessages: number, id: string, at: string) => ({
  importedMessages,
  skippedMessages: 0,
  newestMessageAt: new Date(at),
  oldestMessageAt: new Date(at),
  newestIncomingMessageAt: null,
  newestMessageId: id,
})

/** Feeds each page to the walk's `onPage`, then fails after the given page. */
const walkPages = (
  pages: number,
  failAfter?: number,
  orderTimesByPage: Date[][] = [],
) => {
  mocks.fetchConvMessages.mockImplementation(
    async (props: {
      onPage: (m: never[], d: object, orders: Date[]) => Promise<void>
    }) => {
      for (let page = 1; page <= pages; page += 1) {
        await props.onPage([], {}, orderTimesByPage[page - 1] ?? [])
        if (page === failAfter) {
          throw new Error("Graph 500")
        }
      }
      return { messages: [], discovered: {} }
    },
  )
}

describe("importMessengerConversation tally", () => {
  beforeEach(() => {
    mocks.fetchConvMessages.mockReset()
    mocks.bulkImportMessages.mockReset()
    mocks.recordActivity.mockReset()
    mocks.recordActivity.mockResolvedValue(true)
  })

  it("records the orders of each page in one batch, on the inbox, at the message time", async () => {
    const first = new Date("2026-12-01T00:00:00Z")
    const second = new Date("2026-12-02T00:00:00Z")
    const third = new Date("2026-12-03T00:00:00Z")
    mocks.bulkImportMessages.mockResolvedValue(
      written(0, "1", "2026-12-01T00:00:00Z"),
    )
    walkPages(3, undefined, [[first, second], [], [third]])

    await importMessengerConversation(input())

    expect(mocks.recordActivity).toHaveBeenCalledTimes(2)
    expect(mocks.recordActivity).toHaveBeenNthCalledWith(1, {
      entries: [first, second].map((occurredAt) => ({
        activityType: "channelOrderCreated",
        contactId: "c",
        occurredAt,
        referenceId: "inbox-1",
        referenceType: "inbox",
      })),
      workspaceId: "ws-1",
    })
    expect(mocks.recordActivity.mock.calls[1]?.[0].entries).toHaveLength(1)
  })

  it("writes only what each page newly found as contact enrichment", async () => {
    mocks.bulkImportMessages.mockResolvedValue(
      written(0, "1", "2026-12-01T00:00:00Z"),
    )
    const foundPerPage = [
      { phoneNumber: "+84912345678" },
      {},
      { email: "a@b.co" },
    ]
    mocks.fetchConvMessages.mockImplementation(
      async (props: {
        onPage: (m: never[], d: object, orders: Date[]) => Promise<void>
      }) => {
        for (const found of foundPerPage) {
          await props.onPage([], found, [])
        }
        return { messages: [], discovered: {} }
      },
    )

    await importMessengerConversation(input())

    expect(
      mocks.bulkImportMessages.mock.calls.map(
        ([call]) => call.contactEnrichment,
      ),
    ).toEqual(foundPerPage)
  })

  it("a failed activity write fails the walk, like any other write", async () => {
    mocks.recordActivity.mockRejectedValueOnce(new Error("db down"))
    mocks.bulkImportMessages.mockResolvedValue(
      written(0, "1", "2026-12-01T00:00:00Z"),
    )
    walkPages(1, undefined, [[new Date("2026-12-01T00:00:00Z")]])

    await expect(importMessengerConversation(input())).rejects.toThrow(
      "db down",
    )
  })

  it("keeps what earlier pages wrote when a later page fails", async () => {
    mocks.bulkImportMessages.mockResolvedValueOnce(
      written(3, "900", "2026-01-02T00:00:00Z"),
    )
    walkPages(2, 1)
    const tally = emptyTally()

    await expect(importMessengerConversation(input(tally))).rejects.toThrow()

    expect(tally.importedMessages).toBe(3)
    expect(tally.activity?.aiMarkerMessageId).toBe("900")
  })

  it("a retry with the same tally adds to it instead of replacing it", async () => {
    const tally = emptyTally()
    mocks.bulkImportMessages.mockResolvedValueOnce(
      written(3, "900", "2026-01-02T00:00:00Z"),
    )
    walkPages(2, 1)
    await expect(importMessengerConversation(input(tally))).rejects.toThrow()

    // The second attempt reads another conversation: older messages.
    mocks.bulkImportMessages.mockResolvedValueOnce(
      written(2, "100", "2026-01-01T00:00:00Z"),
    )
    walkPages(1)
    await importMessengerConversation(input(tally))

    expect(tally.importedMessages).toBe(5)
    expect(tally.activity?.aiMarkerMessageId).toBe("900")
    expect(tally.activity?.newestMessageAt).toEqual(
      new Date("2026-01-02T00:00:00Z"),
    )
  })

  it("leaves the AI marker unset when the AI reads the synced history", async () => {
    mocks.bulkImportMessages.mockResolvedValueOnce(
      written(1, "900", "2026-01-02T00:00:00Z"),
    )
    walkPages(1)
    const tally = emptyTally()

    await importMessengerConversation({
      ...input(tally),
      aiReadsSyncedHistory: true,
    })

    expect(tally.activity?.aiMarkerMessageId).toBeNull()
  })
})
