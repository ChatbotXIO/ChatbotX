import type { ContactScanCheckpoint } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enrichForContactInbox: vi.fn(),
  incrementProgress: vi.fn(),
  lockContactScanRun: vi.fn(),
  completeContactScanPage: vi.fn(),
  transaction: vi.fn(),
  invalidateAfterCommittedWrite: vi.fn(),
}))

const tx = { marker: "tx" }

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  coexistSyncRunRepository: {
    lockContactScanRun: mocks.lockContactScanRun,
    incrementProgress: mocks.incrementProgress,
    completeContactScanPage: mocks.completeContactScanPage,
  },
  contactRepository: {
    enrichIfNullForContactInbox: mocks.enrichForContactInbox,
  },
}))

vi.mock("../src/contact/service", () => ({
  contactService: {
    invalidateAfterCommittedWrite: mocks.invalidateAfterCommittedWrite,
  },
}))
vi.mock("../src/inbox/service", () => ({ inboxService: {} }))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))

const { contactScanService } = await import("../src/contact-scan/service")
const { CONTACT_SCAN_ERRORS } = await import("../src/contact-scan/constants")

const EXPECT = { status: "running" as const, claimToken: "tok-1" }

const checkpoint = (doneIds: string[] = []): ContactScanCheckpoint => ({
  v: 1,
  batch: {
    pageNumber: 2,
    nextCursor: "next",
    oldestUpdatedAt: null,
    stopAll: false,
    imported: true,
    items: ["conv-1", "conv-2", "conv-3"].map((conversationId) => ({
      conversationId,
      sourceId: `src-${conversationId}`,
      updatedAt: "2026-12-01T00:00:00.000Z",
      contact: { sourceId: `src-${conversationId}`, firstName: "Name" },
      contactInboxId: `ci-${conversationId}`,
      messageCursor: "m2",
      pagesRead: 1,
      seenCursors: ["m2"],
      done: doneIds.includes(conversationId),
    })),
  },
  discoveryRequests: 4,
})

const commitInput = {
  runId: "run-1",
  expect: EXPECT,
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  contactInboxId: "ci-1",
  conversationId: "conv-1",
  found: { phoneNumber: "+84912345678", email: "a@b.co" },
  coverageLimited: false,
  discoveryRequests: 9,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.transaction.mockImplementation((work: (t: unknown) => unknown) =>
    work(tx),
  )
  mocks.lockContactScanRun.mockResolvedValue({
    progressCheckpoint: checkpoint(),
  })
  mocks.enrichForContactInbox.mockResolvedValue({
    contactId: "contact-1",
    phoneNumber: true,
    email: true,
  })
  mocks.invalidateAfterCommittedWrite.mockResolvedValue(undefined)
  mocks.incrementProgress.mockResolvedValue(1)
})

describe("contactScanService.commitScanItem", () => {
  test("runs the lock, the scoped fill and the run write in one transaction", async () => {
    const result = await contactScanService.commitScanItem(commitInput)

    expect(result).toBe(true)
    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.lockContactScanRun).toHaveBeenCalledWith({
      runId: "run-1",
      expect: EXPECT,
      tx,
    })
    expect(mocks.enrichForContactInbox).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInboxId: "ci-1",
        sourceId: "src-conv-1",
        phoneNumber: "+84912345678",
        email: "a@b.co",
      },
      tx,
    )
    const write = mocks.incrementProgress.mock.calls[0][0]
    expect(write.tx).toBe(tx)
    expect(write.expect).toEqual(EXPECT)
    expect(write.increments).toEqual({
      currentScan: 1,
      phoneFilledCount: 1,
      emailFilledCount: 1,
      limitedCoverageCount: 0,
    })
    expect(write.fields.attempts).toBe(1)
    expect(
      write.fields.progressCheckpoint.batch.items.map(
        (item: { done: boolean }) => item.done,
      ),
    ).toEqual([true, false, false])
  })

  test("the other items keep their contact and contact inbox through the stored-checkpoint round trip; the finished one keeps only its identity", async () => {
    await contactScanService.commitScanItem(commitInput)

    const written = mocks.incrementProgress.mock.calls[0][0].fields
      .progressCheckpoint as ContactScanCheckpoint
    const [finished, ...others] = written.batch?.items ?? []
    expect(finished).toEqual({
      conversationId: "conv-1",
      sourceId: "src-conv-1",
      updatedAt: "2026-12-01T00:00:00.000Z",
      done: true,
    })
    expect(others).toEqual(checkpoint().batch?.items.slice(1))
    expect(others.map((item) => item.contactInboxId)).toEqual([
      "ci-conv-2",
      "ci-conv-3",
    ])
    expect(others.map((item) => item.contact?.firstName)).toEqual([
      "Name",
      "Name",
    ])
  })

  test("stores the run-wide request count in the same write, and never lowers it", async () => {
    await contactScanService.commitScanItem(commitInput)
    await contactScanService.commitScanItem({
      ...commitInput,
      discoveryRequests: 2,
    })

    const counts = mocks.incrementProgress.mock.calls.map(
      ([call]) => call.fields.progressCheckpoint.discoveryRequests,
    )
    // The stored count is 4: 9 raises it, 2 does not lower it.
    expect(counts).toEqual([9, 4])
    expect(mocks.incrementProgress).toHaveBeenCalledTimes(2)
  })

  test("takes the participant from the locked batch item, never from the caller", async () => {
    await contactScanService.commitScanItem({
      ...commitInput,
      conversationId: "conv-2",
      // A caller cannot name the participant: only the stored item does.
      ...({ sourceId: "forged" } as object),
    })

    expect(mocks.enrichForContactInbox.mock.calls[0][0].sourceId).toBe(
      "src-conv-2",
    )
  })

  test("counts only the fields this call really filled, and a limited conversation once", async () => {
    mocks.enrichForContactInbox.mockResolvedValue({
      contactId: "contact-1",
      phoneNumber: false,
      email: true,
    })

    const result = await contactScanService.commitScanItem({
      ...commitInput,
      coverageLimited: true,
    })

    expect(result).toBe(true)
    expect(mocks.incrementProgress.mock.calls[0][0].increments).toEqual({
      currentScan: 1,
      phoneFilledCount: 0,
      emailFilledCount: 1,
      limitedCoverageCount: 1,
    })
  })

  test("a filled phone or email invalidates that contact's cache once, after the transaction", async () => {
    let transactionDone = false
    mocks.transaction.mockImplementation(
      async (work: (t: unknown) => unknown) => {
        const result = await work(tx)
        transactionDone = true
        return result
      },
    )
    mocks.invalidateAfterCommittedWrite.mockImplementation(() => {
      expect(transactionDone).toBe(true)
      return Promise.resolve()
    })

    await contactScanService.commitScanItem(commitInput)

    expect(mocks.invalidateAfterCommittedWrite).toHaveBeenCalledOnce()
    expect(mocks.invalidateAfterCommittedWrite).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
  })

  test("nothing filled, a replay or a lost run invalidates nothing", async () => {
    mocks.enrichForContactInbox.mockResolvedValue({
      contactId: null,
      phoneNumber: false,
      email: false,
    })
    await contactScanService.commitScanItem(commitInput)

    mocks.lockContactScanRun.mockResolvedValue({
      progressCheckpoint: checkpoint(["conv-1"]),
    })
    await contactScanService.commitScanItem(commitInput)

    mocks.lockContactScanRun.mockResolvedValue(null)
    await contactScanService.commitScanItem(commitInput)

    expect(mocks.invalidateAfterCommittedWrite).not.toHaveBeenCalled()
  })

  test("an empty find runs no fill statement, counts nothing filled and invalidates nothing", async () => {
    const result = await contactScanService.commitScanItem({
      ...commitInput,
      found: {},
      coverageLimited: true,
    })

    expect(result).toBe(true)
    expect(mocks.enrichForContactInbox).not.toHaveBeenCalled()
    expect(mocks.incrementProgress.mock.calls[0][0].increments).toEqual({
      currentScan: 1,
      phoneFilledCount: 0,
      emailFilledCount: 0,
      limitedCoverageCount: 1,
    })
    expect(mocks.invalidateAfterCommittedWrite).not.toHaveBeenCalled()
  })

  test("a committed item clears a transient error left by an earlier failed read", async () => {
    await contactScanService.commitScanItem(commitInput)

    expect(mocks.incrementProgress.mock.calls[0][0].fields).toMatchObject({
      currentError: null,
    })
  })

  test("a run that is no longer the caller's writes nothing", async () => {
    mocks.lockContactScanRun.mockResolvedValue(null)

    const result = await contactScanService.commitScanItem(commitInput)

    expect(result).toBe(false)
    expect(mocks.enrichForContactInbox).not.toHaveBeenCalled()
    expect(mocks.incrementProgress).not.toHaveBeenCalled()
  })

  test("a replayed item counts nothing and writes no contact", async () => {
    mocks.lockContactScanRun.mockResolvedValue({
      progressCheckpoint: checkpoint(["conv-1"]),
    })

    const result = await contactScanService.commitScanItem(commitInput)

    expect(result).toBe(true)
    expect(mocks.enrichForContactInbox).not.toHaveBeenCalled()
    expect(mocks.incrementProgress).not.toHaveBeenCalled()
  })

  test("a conversation outside the batch is an error, not a silent skip", async () => {
    await expect(
      contactScanService.commitScanItem({
        ...commitInput,
        conversationId: "conv-unknown",
      }),
    ).rejects.toMatchObject({ code: "contactScanItemUnknown" })
    expect(mocks.enrichForContactInbox).not.toHaveBeenCalled()
  })

  test("a missing checkpoint is an error", async () => {
    mocks.lockContactScanRun.mockResolvedValue({ progressCheckpoint: null })

    await expect(
      contactScanService.commitScanItem(commitInput),
    ).rejects.toMatchObject({ code: "contactScanCheckpointInvalid" })
  })

  test("a failed contact write fails the transaction before the run is touched", async () => {
    mocks.enrichForContactInbox.mockRejectedValue(new Error("db down"))

    await expect(
      contactScanService.commitScanItem(commitInput),
    ).rejects.toThrow("db down")
    expect(mocks.incrementProgress).not.toHaveBeenCalled()
  })
})

describe("contactScanService.markScanItemsDone", () => {
  test("the items it leaves open keep their contact and contact inbox; the ones it marks keep only their identity", async () => {
    await contactScanService.markScanItemsDone({
      runId: "run-1",
      expect: EXPECT,
      conversationIds: ["conv-1"],
    })

    const written = mocks.incrementProgress.mock.calls[0][0].fields
      .progressCheckpoint as ContactScanCheckpoint
    const [marked, ...open] = written.batch?.items ?? []
    expect(marked).toEqual({
      conversationId: "conv-1",
      sourceId: "src-conv-1",
      updatedAt: "2026-12-01T00:00:00.000Z",
      done: true,
    })
    expect(open).toEqual(checkpoint().batch?.items.slice(1))
  })

  test("marks the items without a contact write and counts the new ones once", async () => {
    mocks.lockContactScanRun.mockResolvedValue({
      progressCheckpoint: checkpoint(["conv-2"]),
    })

    const marked = await contactScanService.markScanItemsDone({
      runId: "run-1",
      expect: EXPECT,
      conversationIds: ["conv-1", "conv-2"],
    })

    expect(marked).toBe(true)
    expect(mocks.enrichForContactInbox).not.toHaveBeenCalled()
    expect(mocks.incrementProgress).toHaveBeenCalledOnce()
    expect(mocks.incrementProgress.mock.calls[0][0].increments).toEqual({
      currentScan: 1,
    })
  })

  test("items marked done as not read count toward limited coverage, once each", async () => {
    mocks.lockContactScanRun.mockResolvedValue({
      progressCheckpoint: checkpoint(["conv-2"]),
    })

    await contactScanService.markScanItemsDone({
      runId: "run-1",
      expect: EXPECT,
      conversationIds: ["conv-1", "conv-2", "conv-3"],
      coverageLimited: true,
    })

    expect(mocks.incrementProgress.mock.calls[0][0].increments).toEqual({
      currentScan: 2,
      limitedCoverageCount: 2,
    })
  })

  test("marking items done clears a transient error left by an earlier failed read", async () => {
    await contactScanService.markScanItemsDone({
      runId: "run-1",
      expect: EXPECT,
      conversationIds: ["conv-1"],
    })

    expect(mocks.incrementProgress.mock.calls[0][0].fields).toMatchObject({
      currentError: null,
    })
  })

  test("a run that is no longer the caller's writes nothing", async () => {
    mocks.lockContactScanRun.mockResolvedValue(null)

    const marked = await contactScanService.markScanItemsDone({
      runId: "run-1",
      expect: EXPECT,
      conversationIds: ["conv-1"],
    })

    expect(marked).toBe(false)
    expect(mocks.incrementProgress).not.toHaveBeenCalled()
  })
})

describe("contactScanService.completePage", () => {
  test("passes the page end to the repository with the limited-coverage sentinel", async () => {
    mocks.completeContactScanPage.mockResolvedValue("partial")

    const status = await contactScanService.completePage({
      runId: "run-1",
      expect: EXPECT,
      resumeCursor: null,
      currentPageNumber: 9,
      terminal: true,
    })

    expect(status).toBe("partial")
    expect(mocks.completeContactScanPage).toHaveBeenCalledWith({
      runId: "run-1",
      expect: EXPECT,
      resumeCursor: null,
      currentPageNumber: 9,
      terminal: true,
      limitedCoverageError: CONTACT_SCAN_ERRORS.limitedCoverage,
    })
  })
})
