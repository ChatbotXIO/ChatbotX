import { beforeEach, describe, expect, test, vi } from "vitest"

const findTags = vi.fn()
const insertValues = vi.fn()
const insertReturning = vi.fn()
const findManyByIds = vi.fn()
const enqueueAttachMany = vi.fn()
const emitTagApplied = vi.fn()
const invalidateCacheByTags = vi.fn()
const selectWhere = vi.fn()
const recordRuleOccurrences = vi.fn(async (..._args: unknown[]) => [])
const enqueuePendingConversionEvents = vi.fn(
  async (..._args: unknown[]) => undefined,
)
const contactInvalidate = vi.fn()

const createSelectBuilder = () => {
  const builder = {
    from: vi.fn(() => builder),
    innerJoin: vi.fn(() => builder),
    where: (...args: unknown[]) => selectWhere(...args),
  }
  return builder
}

const insertChain = () => ({
  values: (values: unknown) => {
    insertValues(values)
    return {
      onConflictDoNothing: () => ({
        returning: (...args: unknown[]) => insertReturning(...args),
      }),
    }
  },
})

vi.mock("@chatbotx.io/database/repositories/contact-tags-changed", () => ({
  markContactTagsChanged: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      tagModel: {
        findMany: (...args: unknown[]) => findTags(...args),
      },
    },
    insert: insertChain,
    select: () => createSelectBuilder(),
    transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      await callback({ insert: insertChain }),
  },
  and: (...args: unknown[]) => ({ and: args }),
  eq: (left: unknown, right: unknown) => ({ eq: [left, right] }),
  findOrFail: vi.fn(),
  inArray: (left: unknown, right: unknown) => ({ inArray: [left, right] }),
  isNull: (column: unknown) => ({ isNull: column }),
  notExists: (query: unknown) => ({ notExists: query }),
  sql: (strings: TemplateStringsArray) => ({ sql: strings.join("?") }),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactInboxModel: {
    id: "ContactInbox.id",
    contactId: "ContactInbox.contactId",
  },
  contactModel: { id: "Contact.id", workspaceId: "Contact.workspaceId" },
  contactsToTagsModel: {
    contactId: "ContactToTag.contactId",
    tagId: "ContactToTag.tagId",
  },
  contactToTagChannelModel: {
    contactInboxId: "ContactToTagChannel.contactInboxId",
    tagId: "ContactToTagChannel.tagId",
  },
  tagModel: {
    id: "Tag.id",
    name: "Tag.name",
    workspaceId: "Tag.workspaceId",
    deletedAt: "Tag.deletedAt",
  },
}))

vi.mock("@chatbotx.io/events", () => ({
  emitTagApplied: (...args: unknown[]) => emitTagApplied(...args),
  emitTagRemoved: vi.fn(),
}))

vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: {
    recordRuleOccurrences: (...args: unknown[]) =>
      recordRuleOccurrences(...args),
    enqueuePendingConversionEvents: (...args: unknown[]) =>
      enqueuePendingConversionEvents(...args),
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: (...args: unknown[]) => invalidateCacheByTags(...args),
  withCache: async (_key: string, callback: () => Promise<unknown>) =>
    await callback(),
}))

vi.mock("../src/contact", () => ({
  contactService: {
    findManyByIds: (...args: unknown[]) => findManyByIds(...args),
    invalidate: (...args: unknown[]) => contactInvalidate(...args),
  },
}))

vi.mock("../src/tag/sync.service", () => ({
  tagSyncService: {
    enqueueAttachMany: (...args: unknown[]) => enqueueAttachMany(...args),
  },
}))

// The realtime publisher is Redis-backed and irrelevant here (see tag-service-contact-tags-changed.test.ts).
vi.mock("../src/tag/realtime", () => ({
  publishContactTagsChanged: vi.fn(async () => undefined),
}))

const { tagService } = await import("../src/tag/service")

describe("TagService.bulkAttachToContacts", () => {
  beforeEach(() => {
    findTags.mockReset()
    insertValues.mockReset()
    insertReturning.mockReset()
    findManyByIds.mockReset()
    enqueueAttachMany.mockReset()
    emitTagApplied.mockReset()
    invalidateCacheByTags.mockReset()
    contactInvalidate.mockReset()
    selectWhere.mockReset()
    selectWhere.mockResolvedValue([])
    recordRuleOccurrences.mockClear()
    enqueuePendingConversionEvents.mockClear()
  })

  test("attaches only scoped contacts and syncs only newly inserted pairs", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }, { id: "tag-2" }])
    findManyByIds.mockResolvedValueOnce([{ id: "contact-1" }])
    insertReturning.mockResolvedValueOnce([
      { contactId: "contact-1", tagId: "tag-2" },
    ])

    const result = await tagService.bulkAttachToContacts({
      workspaceId: "workspace-1",
      contactIds: ["contact-1", "contact-1", "out-of-scope"],
      tagIds: ["tag-1", "tag-2"],
      accessScope: {
        restrictToAssignedUserId: "assignee-1",
        canViewEmailAndPhone: true,
      },
    })

    expect(findManyByIds).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      ids: ["contact-1", "out-of-scope"],
      accessScope: {
        restrictToAssignedUserId: "assignee-1",
        canViewEmailAndPhone: true,
      },
    })
    expect(insertValues).toHaveBeenCalledWith([
      { contactId: "contact-1", tagId: "tag-1" },
      { contactId: "contact-1", tagId: "tag-2" },
    ])
    expect(emitTagApplied).toHaveBeenCalledTimes(1)
    expect(emitTagApplied).toHaveBeenCalledWith(
      "workspace-1",
      "contact-1",
      "tag-2",
    )
    expect(enqueueAttachMany).toHaveBeenCalledWith([
      {
        workspaceId: "workspace-1",
        contactId: "contact-1",
        tagId: "tag-2",
      },
    ])
    // The occurrence is stored in the transaction of the link insert, for the
    // newly inserted pair only, and its sends are queued once that committed.
    expect(recordRuleOccurrences).toHaveBeenCalledTimes(1)
    expect(recordRuleOccurrences).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: "workspace-1",
      subjects: [
        expect.objectContaining({
          contactId: "contact-1",
          occurrence: { type: "tagApplied", tagId: "tag-2" },
          occurrenceId: expect.any(String),
        }),
      ],
    })
    expect(enqueuePendingConversionEvents).toHaveBeenCalledTimes(1)
    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "tags",
      "tags:workspace-1",
    ])
    expect(contactInvalidate).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      ids: ["contact-1"],
    })
    expect(result).toEqual({ attachedPairCount: 1 })
  })

  test("returns without writing when no active tag belongs to the workspace", async () => {
    findTags.mockResolvedValueOnce([])

    const result = await tagService.bulkAttachToContacts({
      workspaceId: "workspace-1",
      contactIds: ["contact-1"],
      tagIds: ["tag-1"],
    })

    expect(findManyByIds).not.toHaveBeenCalled()
    expect(insertValues).not.toHaveBeenCalled()
    expect(recordRuleOccurrences).not.toHaveBeenCalled()
    expect(result).toEqual({ attachedPairCount: 0 })
  })

  test("recovers already-inserted unsynced pairs on retry", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }])
    findManyByIds.mockResolvedValueOnce([{ id: "contact-1" }])
    insertReturning.mockResolvedValueOnce([])
    selectWhere
      .mockReturnValueOnce({ subquery: "missing channel mapping" })
      .mockResolvedValueOnce([{ contactId: "contact-1", tagId: "tag-1" }])

    const result = await tagService.bulkAttachToContacts({
      workspaceId: "workspace-1",
      contactIds: ["contact-1"],
      tagIds: ["tag-1"],
      recoverUnsyncedPairs: true,
    })

    expect(emitTagApplied).toHaveBeenCalledWith(
      "workspace-1",
      "contact-1",
      "tag-1",
    )
    expect(enqueueAttachMany).toHaveBeenCalledWith([
      {
        workspaceId: "workspace-1",
        contactId: "contact-1",
        tagId: "tag-1",
      },
    ])
    // Re-syncing an existing link is not a new occurrence: nothing was inserted.
    expect(recordRuleOccurrences).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: "workspace-1",
      subjects: [],
    })
    expect(result).toEqual({ attachedPairCount: 0 })
  })
})

describe("TagService.attachToContact", () => {
  beforeEach(() => {
    findTags.mockReset()
    insertValues.mockReset()
    insertReturning.mockReset()
    emitTagApplied.mockReset()
    // attachToContact fires `emitTagApplied(...).catch(...)`, so the mock must
    // return a thenable rather than the default `undefined`.
    emitTagApplied.mockResolvedValue(undefined)
    recordRuleOccurrences.mockClear()
    enqueuePendingConversionEvents.mockClear()
  })

  test("threads contactInboxId into the tagApplied event when provided", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }])
    insertReturning.mockResolvedValueOnce([{ tagId: "tag-1" }])

    await tagService.attachToContact({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      tagIds: ["tag-1"],
      contactInboxId: "contact-inbox-1",
    })

    expect(emitTagApplied).toHaveBeenCalledWith(
      "workspace-1",
      "contact-1",
      "tag-1",
      "contact-inbox-1",
    )
  })

  test("passes contactInboxId as undefined when the caller has no inbox in scope", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }])
    insertReturning.mockResolvedValueOnce([{ tagId: "tag-1" }])

    await tagService.attachToContact({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      tagIds: ["tag-1"],
    })

    expect(emitTagApplied).toHaveBeenCalledWith(
      "workspace-1",
      "contact-1",
      "tag-1",
      undefined,
    )
  })

  test("queues channel tag sync for newly attached pairs only", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }, { id: "tag-2" }])
    insertReturning.mockResolvedValueOnce([{ tagId: "tag-2" }])
    enqueueAttachMany.mockReset()

    await tagService.attachToContact({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      tagIds: ["tag-1", "tag-2"],
    })

    expect(enqueueAttachMany).toHaveBeenCalledWith([
      { workspaceId: "workspace-1", contactId: "contact-1", tagId: "tag-2" },
    ])
  })

  test("does not queue tag sync when every pair already existed", async () => {
    findTags.mockResolvedValueOnce([{ id: "tag-1" }])
    insertReturning.mockResolvedValueOnce([])
    enqueueAttachMany.mockReset()

    await tagService.attachToContact({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      tagIds: ["tag-1"],
    })

    expect(enqueueAttachMany).not.toHaveBeenCalled()
  })
})
