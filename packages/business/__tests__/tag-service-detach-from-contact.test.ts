// @vitest-environment node
import { markContactTagsChanged } from "@chatbotx.io/database/repositories/contact-tags-changed"
import { beforeEach, describe, expect, test, vi } from "vitest"

// tagService.detachFromContact (packages/business/src/tag/service.ts) used to
// swallow emitTagRemoved failures with an empty `.catch(() => {})` — O3 in
// the PR review replaced that with a logged warning so a failed event emit
// isn't silently invisible.

const mockDeleteBuilder = {
  where: vi.fn(),
  returning: vi.fn(),
}
mockDeleteBuilder.where.mockReturnValue(mockDeleteBuilder)

const state = {
  findOrFailError: null as Error | null,
}

vi.mock("@chatbotx.io/database/repositories/contact-tags-changed", () => ({
  markContactTagsChanged: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/database/client", () => {
  // `tx.transaction(fn)` runs `fn` on the same fake client.
  const fakeDb = {
    delete: vi.fn(() => mockDeleteBuilder),
    transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      await callback(fakeDb),
  }
  return {
    db: fakeDb,
    findOrFail: vi.fn(() => {
      if (state.findOrFailError) {
        return Promise.reject(state.findOrFailError)
      }
      return Promise.resolve({})
    }),
    and: (...args: unknown[]) => ({ and: args }),
    eq: (col: unknown, val: unknown) => ({ eq: [col, val] }),
    inArray: (col: unknown, vals: unknown) => ({ inArray: [col, vals] }),
  }
})

vi.mock("@chatbotx.io/database/schema", () => ({
  contactModel: {
    id: "contactModel.id",
    workspaceId: "contactModel.workspaceId",
  },
  contactsToTagsModel: {
    contactId: "contactsToTagsModel.contactId",
    tagId: "contactsToTagsModel.tagId",
  },
}))

const emitTagRemoved = vi.fn(async () => undefined)
vi.mock("@chatbotx.io/events", () => ({
  emitTagRemoved,
  emitTagApplied: vi.fn(async () => undefined),
}))

const loggerWarn = vi.fn()
vi.mock("../src/logger", () => ({
  logger: { warn: loggerWarn, error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

vi.mock("../src/folder/service", () => ({
  folderService: {},
}))

const enqueueDetach = vi.fn(async () => undefined)
vi.mock("../src/tag/sync.service", () => ({
  tagSyncService: { enqueueAttach: vi.fn(), enqueueDetach },
}))

vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: {
    recordRuleOccurrences: vi.fn(async () => []),
    enqueuePendingConversionEvents: vi.fn(async () => undefined),
  },
}))

vi.mock("../src/contact", () => ({
  contactService: {
    findByIdOrFail: vi.fn(),
    findManyByIds: vi.fn(),
    invalidate: vi.fn(async () => undefined),
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  withCache: async (_key: string, callback: () => Promise<unknown>) =>
    await callback(),
}))

// The realtime publisher is Redis-backed and irrelevant here (see tag-service-contact-tags-changed.test.ts).
vi.mock("../src/tag/realtime", () => ({
  publishContactTagsChanged: vi.fn(async () => undefined),
}))

const { tagService } = await import("../src/tag/service")

beforeEach(() => {
  vi.clearAllMocks()
  state.findOrFailError = null
  mockDeleteBuilder.where.mockReturnValue(mockDeleteBuilder)
})

describe("tagService.detachFromContact", () => {
  test("logs a warning (does not throw) when emitTagRemoved fails", async () => {
    mockDeleteBuilder.returning.mockResolvedValue([{ tagId: "tag-1" }])
    emitTagRemoved.mockRejectedValueOnce(new Error("event bus down"))

    await expect(
      tagService.detachFromContact({
        workspaceId: "ws-1",
        contactId: "c-1",
        tagIds: ["tag-1"],
      }),
    ).resolves.toBeUndefined()

    // Let the fire-and-forget .catch() microtask run.
    await Promise.resolve()
    await Promise.resolve()

    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        contactId: "c-1",
        tagId: "tag-1",
      }),
      "Failed to emit tagRemoved event",
    )
  })

  test("does not warn when emitTagRemoved succeeds", async () => {
    mockDeleteBuilder.returning.mockResolvedValue([{ tagId: "tag-1" }])
    emitTagRemoved.mockResolvedValueOnce(undefined)

    await tagService.detachFromContact({
      workspaceId: "ws-1",
      contactId: "c-1",
      tagIds: ["tag-1"],
    })
    await Promise.resolve()

    expect(loggerWarn).not.toHaveBeenCalled()
  })

  test("throws before deleting when the contact is out of scope", async () => {
    state.findOrFailError = new Error("Contact not found")

    await expect(
      tagService.detachFromContact({
        workspaceId: "ws-1",
        contactId: "c-missing",
        tagIds: ["tag-1"],
      }),
    ).rejects.toThrow("Contact not found")

    expect(mockDeleteBuilder.returning).not.toHaveBeenCalled()
  })

  test("queues channel tag cleanup for the removed tags only", async () => {
    mockDeleteBuilder.returning.mockResolvedValue([{ tagId: "tag-1" }])

    await tagService.detachFromContact({
      workspaceId: "ws-1",
      contactId: "c-1",
      tagIds: ["tag-1", "tag-2"],
    })

    expect(enqueueDetach).toHaveBeenCalledTimes(1)
    expect(enqueueDetach).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "c-1",
      tagId: "tag-1",
    })
  })

  test("does not queue tag cleanup when nothing was removed", async () => {
    mockDeleteBuilder.returning.mockResolvedValue([])

    await tagService.detachFromContact({
      workspaceId: "ws-1",
      contactId: "c-1",
      tagIds: ["tag-1"],
    })

    expect(enqueueDetach).not.toHaveBeenCalled()
  })
})

describe("tagService.detachAllFromContact", () => {
  const listed = [{ id: "tag-1" }]

  test("stamps the contact only when its links were really deleted", async () => {
    vi.spyOn(tagService, "listByContactId").mockResolvedValue(listed as never)
    mockDeleteBuilder.returning.mockResolvedValue([{ tagId: "tag-1" }])

    await tagService.detachAllFromContact({
      workspaceId: "ws-1",
      contactId: "c-1",
    })

    expect(markContactTagsChanged).toHaveBeenCalledWith(
      ["c-1"],
      expect.anything(),
    )
  })

  test("does not stamp when the links vanished before the delete", async () => {
    vi.spyOn(tagService, "listByContactId").mockResolvedValue(listed as never)
    mockDeleteBuilder.returning.mockResolvedValue([])

    await tagService.detachAllFromContact({
      workspaceId: "ws-1",
      contactId: "c-1",
    })

    expect(markContactTagsChanged).not.toHaveBeenCalled()
  })
})
