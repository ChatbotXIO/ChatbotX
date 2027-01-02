import {
  type ContactScanCheckpoint,
  finishedContactScanCheckpointItem,
} from "@chatbotx.io/database/partials"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The discovery part of the scan engine (batches, checkpoints, message reads):
 * the real engine, batch walk and discovery policy against fakes for the
 * provider, the contact-scan service and the database. A tiny in-memory
 * "database" keeps the run's checkpoint, so a second job can resume from what
 * the first one saved.
 */

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  enableDiscovery: vi.fn(),
  finish: vi.fn(),
  incrementProgress: vi.fn(),
  updateProgress: vi.fn(),
  yieldForContinuation: vi.fn(),
  reopenReleased: vi.fn(),
  retryOrFail: vi.fn(),
  commitScanItem: vi.fn(),
  markScanItemsDone: vi.fn(),
  completePage: vi.fn(),
  findEnrichable: vi.fn(),
  bulkImport: vi.fn(),
  incrementBy: vi.fn(),
  findWorkspace: vi.fn(),
  loadContext: vi.fn(),
  listPage: vi.fn(),
  readMessagePage: vi.fn(),
  isConversationUnavailable: vi.fn(),
  classifyError: vi.fn(),
  readBackoff: vi.fn(),
  logProviderError: vi.fn(),
  queueAdd: vi.fn(),
  enqueueSnapshots: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  bulkImportChannelContacts: mocks.bulkImport,
  contactScanService: {
    claim: mocks.claim,
    enableDiscovery: mocks.enableDiscovery,
    finish: mocks.finish,
    incrementProgress: mocks.incrementProgress,
    updateProgress: mocks.updateProgress,
    yieldForContinuation: mocks.yieldForContinuation,
    reopenReleased: mocks.reopenReleased,
    retryOrFail: mocks.retryOrFail,
    commitScanItem: mocks.commitScanItem,
    markScanItemsDone: mocks.markScanItemsDone,
    completePage: mocks.completePage,
  },
  contactService: { findEnrichableContactInfo: mocks.findEnrichable },
  quotaEnforcementService: { incrementBy: mocks.incrementBy },
  workspaceService: { find: mocks.findWorkspace },
}))

vi.mock("@chatbotx.io/business/contact-scan", async () => ({
  readContactScanCheckpoint: (await import("@chatbotx.io/database/partials"))
    .contactScanCheckpointSchema.parse,
  CONTACT_SCAN_ERRORS: {
    integrationUnavailable: "integrationUnavailable",
    tokenInvalid: "tokenInvalid",
    graphPermission: "graphPermission",
    providerRetryable: "providerRetryable",
    maxAttempts: "maxAttempts",
    pageFailed: "pageFailed",
    pageImportFailed: "pageImportFailed",
    channelUnsupported: "channelUnsupported",
    scanLimitReached: "scanLimitReached",
    limitedCoverage: "limitedCoverage",
  },
  CONTACT_SCAN_MAX_PAGES: 5000,
  CONTACT_SCAN_MAX_DISCOVERY_PAGES: 100_000,
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  sanitizePublicText: (value: string) => value,
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { contactScan: "contactScan" },
  buildContactScanPageJobId: ({
    runId,
    attempts,
    pageNumber,
    generation,
  }: {
    runId: string
    attempts: number
    pageNumber: number
    generation?: number
  }) =>
    `contact-scan-${runId}-${attempts}-page-${pageNumber}${
      generation === undefined ? "" : `-gen-${generation}`
    }`,
  integrationQueue: { add: mocks.queueAdd },
}))

vi.mock("../src/integration/handlers/contact-scan/adapter", () => ({
  contactScanAdapters: {
    messenger: {
      channel: "messenger",
      provider: "messenger",
      loadContext: mocks.loadContext,
      listPage: mocks.listPage,
      readMessagePage: mocks.readMessagePage,
      isConversationUnavailable: mocks.isConversationUnavailable,
      classifyError: mocks.classifyError,
      readBackoff: mocks.readBackoff,
    },
  },
}))

vi.mock(
  "../src/integration/handlers/contact-scan/pacing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/integration/handlers/contact-scan/pacing")
      >()
    return {
      ...actual,
      CONTACT_SCAN_PACING: {
        ...actual.CONTACT_SCAN_PACING,
        pageGapMs: 1,
        maxMessagePagesPerConversation: 3,
        maxDiscoveryRequestsPerRun: 6,
      },
    }
  },
)

vi.mock("../src/integration/handlers/profile-snapshot/queue", () => ({
  enqueueProfileSnapshotJobs: mocks.enqueueSnapshots,
}))

const { runContactScan } = await import(
  "../src/integration/handlers/contact-scan/engine"
)

const SAME_PAGE_JOB_ID = /^contact-scan-run-1-1-page-2-gen-\d+$/
const GENERATION_JOB_ID = /-gen-\d+$/
const RUN_ID = "run-1"
const WORKSPACE_ID = "ws-1"
const GUARD = { status: "running" as const, claimToken: "token-1" }
const CEILING = new Date("2026-01-01T00:00:00Z")
const UPDATED = new Date("2026-06-01T00:00:00Z")
const PHONE_TEXT = "call me 0912 345 678"
const PHONE = "+84912345678"
const EMAIL_TEXT = "mail me at buyer@example.com"
const BOTH = { phoneNumber: true, email: true }

const context = {
  inbox: { id: "inbox-1", workspaceId: WORKSPACE_ID, channel: "messenger" },
}

/** What the fake database holds for the run between jobs. */
const db = { checkpoint: null as ContactScanCheckpoint | null }

const run = (overrides: Record<string, unknown> = {}) => ({
  id: RUN_ID,
  workspaceId: WORKSPACE_ID,
  integrationId: "int-1",
  channel: "messenger" as const,
  claimToken: "token-1",
  attempts: 1,
  scanFromAt: CEILING,
  lastSyncedAt: null,
  resumeCursor: null,
  currentPageNumber: 0,
  phoneFilledCount: 0,
  emailFilledCount: 0,
  limitedCoverageCount: 0,
  progressCheckpoint: db.checkpoint,
  ...overrides,
})

const conversation = (sourceId: string) => ({
  conversationId: `conv-${sourceId}`,
  contact: { sourceId, firstName: `Name ${sourceId}` },
  updatedAt: UPDATED,
})

const messagePage = (
  rows: Array<{ text: string; fromCustomer?: boolean }>,
  extra: { after?: string; complete?: boolean; usagePercent?: number } = {},
) => ({
  rows: rows.map((row) => ({
    createdAt: new Date("2026-05-30T00:00:00Z"),
    text: row.text,
    fromCustomer: row.fromCustomer ?? true,
    hasContent: true,
  })),
  after: extra.after,
  usageSignal:
    extra.usagePercent === undefined
      ? null
      : { usagePercent: extra.usagePercent },
  complete: extra.complete ?? true,
})

const go = () => runContactScan({ runId: RUN_ID, workspaceId: WORKSPACE_ID })

/** The items of the checkpoint the run last saved. */
const storedItems = () => db.checkpoint?.batch?.items ?? []

const commits = () =>
  mocks.commitScanItem.mock.calls.map(
    ([input]) =>
      input as {
        conversationId: string
        contactInboxId: string
        found: { phoneNumber?: string; email?: string }
        coverageLimited: boolean
        discoveryRequests: number
      },
  )

beforeEach(() => {
  vi.clearAllMocks()
  db.checkpoint = null
  mocks.findWorkspace.mockResolvedValue({
    id: WORKSPACE_ID,
    ownerId: "owner-1",
    targetCountry: "VN",
  })
  mocks.loadContext.mockResolvedValue(context)
  mocks.claim.mockImplementation(() => Promise.resolve(run()))
  mocks.yieldForContinuation.mockResolvedValue(1)
  mocks.enableDiscovery.mockResolvedValue(1)
  mocks.finish.mockResolvedValue(1)
  mocks.retryOrFail.mockResolvedValue("retry")
  mocks.readBackoff.mockReturnValue(null)
  mocks.queueAdd.mockResolvedValue(undefined)
  mocks.incrementBy.mockResolvedValue(undefined)
  mocks.enqueueSnapshots.mockResolvedValue(undefined)
  mocks.isConversationUnavailable.mockReturnValue(false)
  mocks.findEnrichable.mockImplementation(
    ({ contactInboxIds }: { contactInboxIds: string[] }) =>
      Promise.resolve(new Map(contactInboxIds.map((id) => [id, BOTH]))),
  )
  mocks.bulkImport.mockImplementation(
    ({ contacts }: { contacts: Array<{ sourceId: string }> }) =>
      Promise.resolve({
        importedContacts: contacts.length,
        skippedContacts: 0,
        contactInboxIds: new Map(
          contacts.map((contact) => [
            contact.sourceId,
            {
              contactInboxId: `ci-${contact.sourceId}`,
            },
          ]),
        ),
        newContactInboxIds: new Map(),
      }),
  )
  // The run's saved checkpoint lives in `db`, whichever write carried it.
  const keepCheckpoint = (input: {
    fields?: { progressCheckpoint?: ContactScanCheckpoint }
  }) => {
    if (input.fields?.progressCheckpoint) {
      db.checkpoint = structuredClone(input.fields.progressCheckpoint)
    }
    return Promise.resolve(1)
  }
  mocks.updateProgress.mockImplementation(keepCheckpoint)
  mocks.incrementProgress.mockImplementation(keepCheckpoint)
  // What the real writes leave behind: a finished item keeps only its identity.
  const markDone = (conversationIds: string[]) => {
    const batch = db.checkpoint?.batch
    if (!batch) {
      return
    }
    batch.items = batch.items.map((item) =>
      conversationIds.includes(item.conversationId)
        ? finishedContactScanCheckpointItem(item)
        : item,
    )
  }
  mocks.commitScanItem.mockImplementation(
    (input: {
      conversationId: string
      found: { phoneNumber?: string; email?: string }
      discoveryRequests: number
    }) => {
      if (db.checkpoint) {
        db.checkpoint.discoveryRequests = Math.max(
          db.checkpoint.discoveryRequests,
          input.discoveryRequests,
        )
      }
      markDone([input.conversationId])
      return Promise.resolve(true)
    },
  )
  mocks.markScanItemsDone.mockImplementation(
    ({ conversationIds }: { conversationIds: string[] }) => {
      markDone(conversationIds)
      return Promise.resolve(true)
    },
  )
  mocks.completePage.mockImplementation(({ terminal }: { terminal: boolean }) =>
    Promise.resolve(terminal ? "succeeded" : "running"),
  )
})

afterEach(() => {
  vi.useRealTimers()
})

describe("runContactScan — turning discovery on", () => {
  const notStartedWithoutCounters = {
    phoneFilledCount: null,
    emailFilledCount: null,
    limitedCoverageCount: null,
  }

  it("a run that has not started and has NULL counters is switched on in one claim-fenced write, then discovers", async () => {
    mocks.claim.mockResolvedValue(run(notStartedWithoutCounters))
    mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
    mocks.readMessagePage.mockResolvedValue(messagePage([{ text: PHONE_TEXT }]))

    await go()

    expect(mocks.enableDiscovery).toHaveBeenCalledOnce()
    expect(mocks.enableDiscovery).toHaveBeenCalledWith({
      runId: RUN_ID,
      expect: GUARD,
    })
    expect(mocks.enableDiscovery.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.listPage.mock.invocationCallOrder[0],
    )
    expect(mocks.listPage.mock.calls[0][0]).toMatchObject({ limit: 25 })
    expect(mocks.commitScanItem).toHaveBeenCalledOnce()
  })

  it("a run that already has counters is not switched on again", async () => {
    mocks.listPage.mockResolvedValue({ entries: [] })

    await go()

    expect(mocks.enableDiscovery).not.toHaveBeenCalled()
  })

  it.each([
    ["a page was walked", { currentPageNumber: 3 }],
    ["a cursor is stored", { resumeCursor: "cursor" }],
    [
      "a checkpoint is stored",
      { progressCheckpoint: { v: 1, batch: null, discoveryRequests: 0 } },
    ],
  ])("a run with NULL counters where %s stays on the plain walk: no write, no message read", async (_name, progress) => {
    mocks.claim.mockResolvedValue(
      run({ ...notStartedWithoutCounters, ...progress }),
    )
    mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })

    await go()

    expect(mocks.enableDiscovery).not.toHaveBeenCalled()
    expect(mocks.listPage.mock.calls[0][0]).not.toHaveProperty("limit")
    expect(mocks.readMessagePage).not.toHaveBeenCalled()
    expect(mocks.commitScanItem).not.toHaveBeenCalled()
  })

  it("a claim lost while switching on abandons the job: nothing is listed, nothing finished", async () => {
    mocks.claim.mockResolvedValue(run(notStartedWithoutCounters))
    mocks.enableDiscovery.mockResolvedValue(0)

    await go()

    expect(mocks.listPage).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(mocks.retryOrFail).not.toHaveBeenCalled()
  })

  it("a switch-on write that throws hands the run back for a retry", async () => {
    mocks.claim.mockResolvedValue(run(notStartedWithoutCounters))
    mocks.enableDiscovery.mockRejectedValue(new Error("db down"))

    await go()

    expect(mocks.retryOrFail).toHaveBeenCalledWith({
      runId: RUN_ID,
      expect: GUARD,
    })
    expect(mocks.listPage).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
  })
})

describe("runContactScan — phone and email discovery", () => {
  describe("one page", () => {
    it("lists a small page, stores the batch BEFORE importing, then imports, reads and commits each conversation", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.readMessagePage
        .mockResolvedValueOnce(messagePage([{ text: PHONE_TEXT }]))
        .mockResolvedValueOnce(messagePage([{ text: EMAIL_TEXT }]))

      await go()

      expect(mocks.listPage.mock.calls[0][0]).toMatchObject({ limit: 25 })
      // The batch is saved (not imported yet) before the contacts are written.
      const firstSave = mocks.updateProgress.mock.calls[0][0].fields
        .progressCheckpoint as ContactScanCheckpoint
      expect(firstSave.batch?.imported).toBe(false)
      expect(firstSave.batch?.items.map((item) => item.conversationId)).toEqual(
        ["conv-u1", "conv-u2"],
      )
      expect(mocks.updateProgress.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.bulkImport.mock.invocationCallOrder[0],
      )
      // One write records the import and each item's contact inbox.
      const importWrite = mocks.incrementProgress.mock.calls[0][0]
      expect(importWrite.increments).toMatchObject({ importedContactCount: 2 })
      expect(
        importWrite.fields.progressCheckpoint.batch.items.map(
          (item: { contactInboxId: string }) => item.contactInboxId,
        ),
      ).toEqual(["ci-u1", "ci-u2"])
      // One gap lookup for the whole batch.
      expect(mocks.findEnrichable).toHaveBeenCalledTimes(1)
      expect(mocks.findEnrichable).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        inboxId: "inbox-1",
        contactInboxIds: ["ci-u1", "ci-u2"],
      })
      expect(commits()).toEqual([
        expect.objectContaining({
          conversationId: "conv-u1",
          contactInboxId: "ci-u1",
          found: { phoneNumber: PHONE },
          coverageLimited: false,
        }),
        expect.objectContaining({
          conversationId: "conv-u2",
          contactInboxId: "ci-u2",
          found: { email: "buyer@example.com" },
        }),
      ])
      // The page ends in one guarded write that also ends the run.
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true, resumeCursor: null }),
      )
      expect(mocks.finish).not.toHaveBeenCalled()
    })

    it("reads the customer's words only, with one request in flight", async () => {
      let inFlight = 0
      let peak = 0
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.readMessagePage.mockImplementation(async () => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await Promise.resolve()
        inFlight -= 1
        return messagePage([
          { text: "Hotline 0901 234 568", fromCustomer: false },
        ])
      })

      await go()

      expect(peak).toBe(1)
      expect(commits().map((commit) => commit.found)).toEqual([{}, {}])
    })

    it("passes the peer and the item's own cursor to the provider read", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )

      await go()

      expect(mocks.readMessagePage.mock.calls[0][0]).toMatchObject({
        context,
        conversationId: "conv-u1",
        peerId: "u1",
        cursor: undefined,
      })
    })

    it("a conversation with no gap is never read: all of them are marked done in ONE write", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.findEnrichable.mockResolvedValue(new Map())

      await go()

      expect(mocks.readMessagePage).not.toHaveBeenCalled()
      expect(mocks.markScanItemsDone).toHaveBeenCalledOnce()
      expect(mocks.markScanItemsDone.mock.calls[0][0].conversationIds).toEqual([
        "conv-u1",
        "conv-u2",
      ])
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
      expect(mocks.completePage).toHaveBeenCalledOnce()
    })

    it("only the conversations that still lack something are read", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.findEnrichable.mockResolvedValue(new Map([["ci-u2", BOTH]]))
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )

      await go()

      expect(mocks.markScanItemsDone.mock.calls[0][0].conversationIds).toEqual([
        "conv-u1",
      ])
      expect(mocks.readMessagePage).toHaveBeenCalledOnce()
      expect(commits().map((commit) => commit.conversationId)).toEqual([
        "conv-u2",
      ])
    })

    it("an existing contact missing only its email is filled with the email; a phone it must not get again is not read", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      // The lookup says: email empty; the phone is cleared (not auto-fillable).
      mocks.findEnrichable.mockResolvedValue(
        new Map([["ci-u1", { phoneNumber: false, email: true }]]),
      )
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: `${PHONE_TEXT} and ${EMAIL_TEXT}` }]),
      )

      await go()

      expect(commits()[0].found).toEqual({ email: "buyer@example.com" })
    })

    it("a local number is read with the workspace's own country, not a fixed one", async () => {
      mocks.findWorkspace.mockResolvedValue({
        id: WORKSPACE_ID,
        ownerId: "owner-1",
        targetCountry: "GB",
      })
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "my mobile is 07911 123456" }]),
      )

      await go()

      expect(commits()[0].found).toEqual({ phoneNumber: "+447911123456" })
    })

    it("a contact the import skipped has nothing to fill and is not read", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.bulkImport.mockResolvedValue({
        importedContacts: 0,
        skippedContacts: 1,
        contactInboxIds: new Map(),
        newContactInboxIds: new Map(),
      })

      await go()

      expect(mocks.findEnrichable).not.toHaveBeenCalled()
      expect(mocks.readMessagePage).not.toHaveBeenCalled()
      expect(mocks.markScanItemsDone).toHaveBeenCalledOnce()
    })

    it("an empty page still ends through the page-end write", async () => {
      mocks.listPage.mockResolvedValue({ entries: [] })

      await go()

      expect(mocks.bulkImport).not.toHaveBeenCalled()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })
  })

  describe("pages", () => {
    it("moves to the next page after a page end, then ends the run on the last", async () => {
      mocks.listPage
        .mockResolvedValueOnce({ entries: [conversation("u1")], after: "p2" })
        .mockResolvedValueOnce({ entries: [conversation("u2")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )

      await go()

      expect(mocks.listPage.mock.calls.map(([input]) => input.cursor)).toEqual([
        undefined,
        "p2",
      ])
      expect(
        mocks.completePage.mock.calls.map(([input]) => ({
          terminal: input.terminal,
          resumeCursor: input.resumeCursor,
          currentPageNumber: input.currentPageNumber,
        })),
      ).toEqual([
        { terminal: false, resumeCursor: "p2", currentPageNumber: 1 },
        { terminal: true, resumeCursor: null, currentPageNumber: 2 },
      ])
    })

    it("reaching the ceiling ends the run on that page", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [
          conversation("u1"),
          { ...conversation("old"), updatedAt: CEILING },
        ],
        after: "p2",
      })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )

      await go()

      expect(mocks.listPage).toHaveBeenCalledOnce()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("a page end that lost the claim stops the run without a finish", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )
      mocks.completePage.mockResolvedValue(null)

      await go()

      expect(mocks.finish).not.toHaveBeenCalled()
      expect(mocks.listPage).toHaveBeenCalledOnce()
    })
  })

  describe("crash and replay", () => {
    it("a batch stored but not imported is imported from the checkpoint without listing again", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )
      // The first job dies right after its batch was stored.
      mocks.bulkImport.mockRejectedValueOnce(new Error("crash"))
      await go()
      expect(db.checkpoint?.batch?.imported).toBe(false)
      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      mocks.listPage.mockClear()
      mocks.completePage.mockClear()

      await go()

      expect(mocks.listPage).not.toHaveBeenCalled()
      expect(mocks.bulkImport).toHaveBeenCalledTimes(2)
      // Imported from the stored contacts, names included.
      expect(mocks.bulkImport.mock.calls[1][0].contacts).toEqual([
        { sourceId: "u1", firstName: "Name u1" },
        { sourceId: "u2", firstName: "Name u2" },
      ])
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("an imported batch is neither listed nor imported again, and done items are not read again", async () => {
      db.checkpoint = {
        v: 1,
        discoveryRequests: 2,
        batch: {
          pageNumber: 3,
          nextCursor: "p4",
          oldestUpdatedAt: UPDATED.toISOString(),
          stopAll: false,
          imported: true,
          items: ["u1", "u2"].map((id) => ({
            conversationId: `conv-${id}`,
            sourceId: id,
            updatedAt: UPDATED.toISOString(),
            contact: { sourceId: id },
            contactInboxId: `ci-${id}`,
            done: id === "u1",
          })),
        },
      }
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )
      mocks.listPage.mockResolvedValue({ entries: [] })

      await go()

      // The stored batch is finished first; only then is the NEXT page listed.
      expect(mocks.listPage).toHaveBeenCalledOnce()
      expect(mocks.listPage.mock.calls[0][0].cursor).toBe("p4")
      expect(mocks.bulkImport).not.toHaveBeenCalled()
      expect(commits().map((commit) => commit.conversationId)).toEqual([
        "conv-u2",
      ])
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({
          currentPageNumber: 3,
          resumeCursor: "p4",
          terminal: false,
        }),
      )
    })
  })

  describe("waits and the deadline", () => {
    it("high usage keeps the good response, saves the item's cursor and state, and continues the SAME page after the wait", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValueOnce(
        messagePage([{ text: PHONE_TEXT }], { after: "m2", usagePercent: 90 }),
      )

      await go()

      // The response was consumed: its phone is in the saved state.
      const item = storedItems()[0]
      expect(item).toMatchObject({
        messageCursor: "m2",
        pagesRead: 1,
        done: false,
      })
      expect(item.discovery?.found).toEqual({ phoneNumber: PHONE })
      expect(mocks.readMessagePage).toHaveBeenCalledOnce()
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
      expect(mocks.completePage).not.toHaveBeenCalled()
      // 2 minutes, as a delayed job with a unique generation (same page).
      expect(mocks.yieldForContinuation).toHaveBeenCalledOnce()
      const [data, options] = mocks.queueAdd.mock.calls[0].slice(1)
      expect(data.data).toEqual({ runId: RUN_ID, workspaceId: WORKSPACE_ID })
      expect(options.delay).toBe(120_000)
      expect(options.jobId).toMatch(SAME_PAGE_JOB_ID)

      // The next job resumes the thread from its saved cursor.
      mocks.readMessagePage.mockResolvedValueOnce(
        messagePage([{ text: EMAIL_TEXT }]),
      )
      await go()

      expect(mocks.readMessagePage.mock.calls[1][0].cursor).toBe("m2")
      expect(mocks.listPage).toHaveBeenCalledOnce()
      expect(commits()[0].found).toEqual({
        phoneNumber: PHONE,
        email: "buyer@example.com",
      })
    })

    it("the chunk deadline is checked before every request: a thread yields mid-way and resumes", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockImplementationOnce(() => {
        // That request took longer than the chunk's budget.
        vi.setSystemTime(Date.now() + 5 * 60_000)
        return Promise.resolve(
          messagePage([{ text: "hello there" }], { after: "m2" }),
        )
      })

      await go()

      expect(mocks.readMessagePage).toHaveBeenCalledOnce()
      expect(storedItems()[0]).toMatchObject({
        messageCursor: "m2",
        pagesRead: 1,
      })
      expect(mocks.queueAdd.mock.calls[0][2].delay).toBe(5000)
    })

    it("an incomplete page is limited coverage; the flag survives a yield and a later complete page", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValueOnce(
        messagePage([{ text: "hello there" }], {
          after: "m2",
          complete: false,
          usagePercent: 90,
        }),
      )
      await go()
      expect(storedItems()[0].coverageLimited).toBe(true)

      mocks.readMessagePage.mockResolvedValueOnce(
        messagePage([{ text: "hello there" }], { complete: true }),
      )
      await go()

      expect(commits()[0].coverageLimited).toBe(true)
    })

    it("a pacing wait after the last request of a page delays the next page", async () => {
      mocks.listPage
        .mockResolvedValueOnce({ entries: [conversation("u1")], after: "p2" })
        .mockResolvedValue({ entries: [] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }], { usagePercent: 90 }),
      )

      await go()

      expect(mocks.listPage).toHaveBeenCalledOnce()
      expect(mocks.queueAdd.mock.calls[0][2].delay).toBe(120_000)
    })
  })

  describe("coverage", () => {
    it("a repeated cursor ends the thread as limited coverage", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }], { after: "same" }),
      )

      await go()

      expect(mocks.readMessagePage).toHaveBeenCalledTimes(2)
      expect(commits()[0].coverageLimited).toBe(true)
    })

    it("the per-conversation page cap with a cursor left is limited coverage", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      let page = 0
      mocks.readMessagePage.mockImplementation(() => {
        page += 1
        return Promise.resolve(
          messagePage([{ text: "hello there" }], { after: `m${page + 1}` }),
        )
      })

      await go()

      expect(mocks.readMessagePage).toHaveBeenCalledTimes(3)
      expect(commits()[0].coverageLimited).toBe(true)
    })

    it("a thread read to its end, or stopped by the discovery policy, is complete", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage
        .mockResolvedValueOnce(
          messagePage([{ text: "hello there" }], { after: "m2" }),
        )
        .mockResolvedValueOnce(messagePage([{ text: "bye now" }]))

      await go()

      expect(commits()[0].coverageLimited).toBe(false)
    })

    it("the run's request budget stops discovery for the rest of the run: imports continue, the rest is limited", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      let page = 0
      mocks.readMessagePage.mockImplementation(() => {
        page += 1
        return Promise.resolve(
          messagePage([{ text: "hello there" }], { after: `m${page}-more` }),
        )
      })
      // Budget is 6 requests, the page cap 3 per thread: u1 uses 3, u2 uses 3.
      db.checkpoint = { v: 1, discoveryRequests: 4, batch: null }
      mocks.claim.mockImplementation(() => Promise.resolve(run()))

      await go()

      // 2 requests were left: u1 got them (cut by the budget), u2 got none.
      expect(mocks.readMessagePage).toHaveBeenCalledTimes(2)
      expect(commits().map((commit) => commit.coverageLimited)).toEqual([true])
      // u2 is not read: it is marked done as limited coverage, in one write.
      expect(mocks.markScanItemsDone).toHaveBeenCalledOnce()
      expect(mocks.markScanItemsDone).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationIds: ["conv-u2"],
          coverageLimited: true,
        }),
      )
      expect(mocks.bulkImport).toHaveBeenCalledOnce()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("once the run's request budget is spent, every conversation left is marked done as limited in ONE write, with no read and no commit each", async () => {
      mocks.listPage.mockResolvedValue({
        entries: ["u1", "u2", "u3", "u4", "u5"].map(conversation),
      })
      db.checkpoint = { v: 1, discoveryRequests: 6, batch: null }
      mocks.claim.mockImplementation(() => Promise.resolve(run()))

      await go()

      expect(mocks.readMessagePage).not.toHaveBeenCalled()
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
      expect(mocks.markScanItemsDone).toHaveBeenCalledOnce()
      expect(mocks.markScanItemsDone.mock.calls[0][0]).toMatchObject({
        conversationIds: ["u1", "u2", "u3", "u4", "u5"].map(
          (id) => `conv-${id}`,
        ),
        coverageLimited: true,
      })
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("a finished conversation is ONE write: the run-wide request count rides the commit, no save before it", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )
      db.checkpoint = { v: 1, discoveryRequests: 1, batch: null }
      mocks.claim.mockImplementation(() => Promise.resolve(run()))

      await go()

      expect(commits()[0].discoveryRequests).toBe(2)
      // Only the batch store wrote the checkpoint; reading and committing did not.
      expect(mocks.updateProgress).toHaveBeenCalledOnce()
      expect(db.checkpoint?.discoveryRequests).toBe(2)
    })

    it("a deleted thread (the Phase 0 answer) is limited coverage and the scan goes on to the next thread", async () => {
      const gone = new Error("This Message has been deleted")
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.readMessagePage
        .mockRejectedValueOnce(gone)
        .mockResolvedValueOnce(messagePage([{ text: PHONE_TEXT }]))
      mocks.isConversationUnavailable.mockImplementation(
        ({ error }: { error: unknown }) => error === gone,
      )

      await go()

      expect(commits()).toEqual([
        expect.objectContaining({
          conversationId: "conv-u1",
          found: {},
          coverageLimited: true,
        }),
        expect.objectContaining({
          conversationId: "conv-u2",
          found: { phoneNumber: PHONE },
          coverageLimited: false,
        }),
      ])
      // The run-level handlers never saw it.
      expect(mocks.classifyError).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("a permission error on a read is a run-level failure, never a per-thread skip", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockRejectedValue(new Error("(#200) permission"))
      mocks.classifyError.mockReturnValue("graphPermission")

      await go()

      expect(mocks.finish).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          currentError: "graphPermission",
        }),
      )
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
      expect(mocks.completePage).not.toHaveBeenCalled()
    })

    it("a rate limit on a read saves what the thread had read, then waits and retries the same page", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage
        .mockResolvedValueOnce(
          messagePage([{ text: PHONE_TEXT }], { after: "m2" }),
        )
        .mockRejectedValueOnce(new Error("rate limited"))
      mocks.classifyError.mockReturnValue("rateLimited")
      mocks.readBackoff.mockReturnValue({ retryAfterMs: 60_000 })

      await go()

      expect(storedItems()[0]).toMatchObject({
        messageCursor: "m2",
        pagesRead: 1,
      })
      expect(storedItems()[0].discovery?.found).toEqual({ phoneNumber: PHONE })
      expect(mocks.queueAdd.mock.calls[0][2].delay).toBe(60_000)
      expect(mocks.queueAdd.mock.calls[0][2].jobId).toMatch(GENERATION_JOB_ID)
      expect(mocks.finish).not.toHaveBeenCalled()
    })

    it("a transient error on a read goes back to the sweeper and keeps the stored batch", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockRejectedValue(new Error("socket hang up"))
      mocks.classifyError.mockReturnValue("retryable")

      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      expect(db.checkpoint?.batch?.imported).toBe(true)
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
    })

    it("a transient read error then a resume finishes the run on the stored batch, with the error cleared by every write on the way", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockRejectedValueOnce(new Error("socket hang up"))
      mocks.classifyError.mockReturnValue("retryable")
      await go()
      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      mocks.listPage.mockClear()
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )

      await go()

      expect(mocks.listPage).not.toHaveBeenCalled()
      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      expect(mocks.commitScanItem).toHaveBeenCalledOnce()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("the write that stores a batch clears an error an earlier failure left", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })

      await go()

      expect(mocks.updateProgress.mock.calls[0][0].fields).toMatchObject({
        currentError: null,
      })
    })

    it("a commit that fails to persist goes back for a bounded retry, never to the provider classifier; the resume commits it once", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )
      mocks.commitScanItem.mockRejectedValueOnce(new Error("statement timeout"))

      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledWith({
        runId: RUN_ID,
        expect: GUARD,
        retryError: "pageImportFailed",
      })
      expect(mocks.classifyError).not.toHaveBeenCalled()
      expect(mocks.logProviderError).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
      // The last durable checkpoint stays: batch stored, imported, item open.
      expect(db.checkpoint?.batch?.imported).toBe(true)
      expect(storedItems().map((item) => item.done)).toEqual([false])
      mocks.listPage.mockClear()

      await go()

      expect(mocks.listPage).not.toHaveBeenCalled()
      expect(mocks.bulkImport).toHaveBeenCalledOnce()
      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      // Two attempts, one success: the item is counted by that one commit.
      expect(mocks.commitScanItem).toHaveBeenCalledTimes(2)
      expect(mocks.commitScanItem.mock.results[1]?.type).toBe("return")
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("when the hand-back fails too, the job is abandoned: no classifier, no finish, the checkpoint stays, and the scheduler's replay commits once", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )
      mocks.commitScanItem.mockRejectedValueOnce(new Error("statement timeout"))
      mocks.retryOrFail.mockRejectedValueOnce(new Error("statement timeout"))

      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      expect(mocks.classifyError).not.toHaveBeenCalled()
      expect(mocks.logProviderError).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
      expect(mocks.completePage).not.toHaveBeenCalled()
      expect(db.checkpoint?.batch?.imported).toBe(true)
      expect(storedItems().map((item) => item.done)).toEqual([false])
      mocks.listPage.mockClear()

      // The scheduler re-picks the stale run: a new claim resumes the batch.
      await go()

      expect(mocks.listPage).not.toHaveBeenCalled()
      expect(mocks.bulkImport).toHaveBeenCalledOnce()
      // One failed attempt, one commit that went through: nothing counted twice.
      expect(mocks.commitScanItem).toHaveBeenCalledTimes(2)
      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      expect(mocks.finish).not.toHaveBeenCalled()
      expect(mocks.completePage).toHaveBeenCalledWith(
        expect.objectContaining({ terminal: true }),
      )
    })

    it("when the hand-back fails after a failed import or page end, the job is abandoned the same way", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )
      mocks.retryOrFail.mockRejectedValue(new Error("statement timeout"))
      mocks.bulkImport.mockRejectedValueOnce(new Error("db down"))

      await go()

      mocks.completePage.mockRejectedValueOnce(new Error("db down"))
      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledTimes(2)
      expect(mocks.classifyError).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
    })

    it("a page end that fails to persist goes back for a bounded retry too", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: "hello there" }]),
      )
      mocks.completePage.mockRejectedValueOnce(new Error("db down"))

      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledOnce()
      expect(mocks.classifyError).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
    })

    it("a contact import that throws hands the page back for a retry; the batch stays stored", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.bulkImport.mockRejectedValue(new Error("db down"))

      await go()

      expect(mocks.retryOrFail).toHaveBeenCalledWith({
        runId: RUN_ID,
        expect: GUARD,
        retryError: "pageImportFailed",
      })
      expect(db.checkpoint?.batch?.imported).toBe(false)
      expect(mocks.readMessagePage).not.toHaveBeenCalled()
    })
  })

  describe("a run that is no longer ours", () => {
    it("a commit that lost the claim (taken over or cancelled) stops everything: no more reads, no page end", async () => {
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1"), conversation("u2")],
      })
      mocks.readMessagePage.mockResolvedValue(
        messagePage([{ text: PHONE_TEXT }]),
      )
      mocks.commitScanItem.mockResolvedValue(false)

      await go()

      expect(mocks.readMessagePage).toHaveBeenCalledOnce()
      expect(mocks.commitScanItem).toHaveBeenCalledOnce()
      expect(mocks.completePage).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
      expect(mocks.queueAdd).not.toHaveBeenCalled()
    })

    it("a batch write that lost the claim stops before any contact is written", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.updateProgress.mockResolvedValue(0)

      await go()

      expect(mocks.bulkImport).not.toHaveBeenCalled()
      expect(mocks.readMessagePage).not.toHaveBeenCalled()
    })

    it("marking the no-gap items done after a lost claim stops the run", async () => {
      mocks.listPage.mockResolvedValue({ entries: [conversation("u1")] })
      mocks.findEnrichable.mockResolvedValue(new Map())
      mocks.markScanItemsDone.mockResolvedValue(false)

      await go()

      expect(mocks.completePage).not.toHaveBeenCalled()
      expect(mocks.finish).not.toHaveBeenCalled()
    })
  })

  describe("the runaway ceiling", () => {
    const stopsAtCeiling = () =>
      expect(mocks.finish).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "partial",
          currentError: "scanLimitReached",
        }),
      )

    it("a run that lists 25 a page goes on at the legacy ceiling of 5000 pages and stops at 100,000", async () => {
      mocks.listPage.mockResolvedValue({ entries: [] })
      mocks.claim.mockResolvedValue(run({ currentPageNumber: 5000 }))
      await go()
      expect(mocks.listPage).toHaveBeenCalledOnce()
      expect(mocks.finish).not.toHaveBeenCalled()

      mocks.listPage.mockClear()
      mocks.claim.mockResolvedValue(run({ currentPageNumber: 100_000 }))
      await go()
      expect(mocks.listPage).not.toHaveBeenCalled()
      stopsAtCeiling()
    })

    it("a run created before discovery existed keeps the ceiling it had: 5000 pages", async () => {
      mocks.claim.mockResolvedValue(
        run({
          phoneFilledCount: null,
          emailFilledCount: null,
          limitedCoverageCount: null,
          currentPageNumber: 5000,
        }),
      )

      await go()

      expect(mocks.listPage).not.toHaveBeenCalled()
      stopsAtCeiling()
    })
  })

  describe("a run created before discovery existed", () => {
    it("keeps the plain walk: no batch, no gap lookup, no message read", async () => {
      mocks.claim.mockResolvedValue(
        run({
          phoneFilledCount: null,
          emailFilledCount: null,
          limitedCoverageCount: null,
          // An older worker already walked a page.
          currentPageNumber: 1,
        }),
      )
      mocks.listPage.mockResolvedValue({
        entries: [conversation("u1")],
      })
      mocks.incrementProgress.mockResolvedValue(1)

      await go()

      expect(mocks.listPage.mock.calls[0][0]).not.toHaveProperty("limit")
      expect(mocks.readMessagePage).not.toHaveBeenCalled()
      expect(mocks.findEnrichable).not.toHaveBeenCalled()
      expect(mocks.commitScanItem).not.toHaveBeenCalled()
      expect(mocks.completePage).not.toHaveBeenCalled()
      expect(mocks.finish).toHaveBeenCalledWith(
        expect.objectContaining({ status: "succeeded" }),
      )
    })
  })
})
