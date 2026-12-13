import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// tagChannelRepository — TagChannel / ContactToTagChannel / ContactsToTags
// mutations backing sync-channel-labels.ts and sync-tag.ts. Mocks db at the
// module boundary and asserts onConflict targets / early-return chains that
// were moved verbatim from the original handlers.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  and: vi.fn((...conditions: unknown[]) => ({ and: conditions })),
  eq: vi.fn((column: unknown, value: unknown) => ({ eq: [column, value] })),
  inArray: vi.fn((column: unknown, values: unknown[]) => ({
    inArray: [column, values],
  })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: [strings, values],
  })),
  insert: vi.fn(),
  update: vi.fn(),
  deleteFn: vi.fn(),
  select: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  createId: vi.fn(),
  transaction: vi.fn(),
  markContactTagsChanged: vi.fn(),
}))

vi.mock("../src/repositories/contact/tags-changed", () => ({
  markContactTagsChanged: mocks.markContactTagsChanged,
}))

vi.mock("@chatbotx.io/utils", () => ({
  createId: mocks.createId,
}))

vi.mock("../src/client", () => ({
  and: mocks.and,
  eq: mocks.eq,
  inArray: mocks.inArray,
  sql: mocks.sql,
  db: {
    // `tx.transaction(fn)` runs `fn` on the same fake client.
    transaction: (run: (client: unknown) => unknown) => mocks.transaction(run),
    insert: mocks.insert,
    update: mocks.update,
    delete: mocks.deleteFn,
    select: mocks.select,
    query: {
      tagChannelModel: {
        findFirst: mocks.findFirst,
        findMany: mocks.findMany,
      },
      contactToTagChannelModel: { findMany: mocks.findMany },
      contactsToTagsModel: { findMany: mocks.findMany },
    },
  },
}))

vi.mock("../src/schema", () => ({
  tagModel: { id: "id", workspaceId: "workspaceId", name: "name" },
  tagChannelModel: {
    id: "id",
    tagId: "tagId",
    channelType: "channelType",
    integrationId: "integrationId",
    externalLabelId: "externalLabelId",
  },
  contactsToTagsModel: { contactId: "contactId", tagId: "tagId" },
  contactToTagChannelModel: {
    tagId: "tagId",
    tagChannelId: "tagChannelId",
    contactInboxId: "contactInboxId",
  },
  contactInboxModel: { contactId: "contactId", sourceId: "sourceId" },
}))

const { tagChannelRepository } = await import(
  "../src/repositories/tag-channel/repository"
)

function insertChain(finalResult: unknown[] = []) {
  const builder = {
    values: vi.fn(() => builder),
    onConflictDoNothing: vi.fn(() => builder),
    onConflictDoUpdate: vi.fn(() => builder),
    returning: vi.fn(() => Promise.resolve(finalResult)),
  }
  return builder
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createId.mockReset()
  mocks.transaction.mockImplementation((run: (client: unknown) => unknown) =>
    run({ insert: mocks.insert, delete: mocks.deleteFn }),
  )
  let callCount = 0
  mocks.createId.mockImplementation(() => `generated-id-${++callCount}`)
})

describe("upsertLabelMapping", () => {
  test("exits early when the tag upsert returns no row", async () => {
    mocks.insert.mockReturnValueOnce(insertChain([]))

    await tagChannelRepository.upsertLabelMapping({
      workspaceId: "ws-1",
      channelType: "messenger",
      integrationId: "int-1",
      label: { externalLabelId: "ext-1", name: "VIP" },
      contactInbox: { id: "ci-1", contactId: "c-1" },
    })

    expect(mocks.insert).toHaveBeenCalledTimes(1)
    expect(mocks.createId).toHaveBeenCalledTimes(1)
  })

  test("exits early when the tagChannel upsert returns no row", async () => {
    mocks.insert
      .mockReturnValueOnce(insertChain([{ id: "tag-1" }]))
      .mockReturnValueOnce(insertChain([]))

    await tagChannelRepository.upsertLabelMapping({
      workspaceId: "ws-1",
      channelType: "messenger",
      integrationId: "int-1",
      label: { externalLabelId: "ext-1", name: "VIP" },
      contactInbox: { id: "ci-1", contactId: "c-1" },
    })

    expect(mocks.insert).toHaveBeenCalledTimes(2)
    expect(mocks.createId).toHaveBeenCalledTimes(2)
  })

  test("links the contact-inbox to the tag and tagChannel when both upserts succeed", async () => {
    const tagChain = insertChain([{ id: "tag-1" }])
    const tagChannelChain = insertChain([{ id: "tc-1" }])
    const contactsToTagsChain = insertChain([])
    const contactToTagChannelChain = insertChain([])
    mocks.insert
      .mockReturnValueOnce(tagChain)
      .mockReturnValueOnce(tagChannelChain)
      .mockReturnValueOnce(contactsToTagsChain)
      .mockReturnValueOnce(contactToTagChannelChain)

    await tagChannelRepository.upsertLabelMapping({
      workspaceId: "ws-1",
      channelType: "messenger",
      integrationId: "int-1",
      label: { externalLabelId: "ext-1", name: "VIP" },
      contactInbox: { id: "ci-1", contactId: "c-1" },
    })

    // Insert ordering + target tables: tag -> tagChannel -> contactsToTags -> contactToTagChannel.
    expect(mocks.insert).toHaveBeenCalledTimes(4)
    expect(mocks.insert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        workspaceId: "workspaceId",
        name: "name",
      }),
    )
    expect(mocks.insert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        tagId: "tagId",
        channelType: "channelType",
        integrationId: "integrationId",
      }),
    )
    expect(mocks.insert).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ contactId: "contactId", tagId: "tagId" }),
    )
    expect(mocks.insert).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        tagId: "tagId",
        tagChannelId: "tagChannelId",
        contactInboxId: "contactInboxId",
      }),
    )

    // Both link inserts use onConflictDoNothing — never onConflictDoUpdate.
    expect(contactsToTagsChain.onConflictDoNothing).toHaveBeenCalledTimes(1)
    expect(contactToTagChannelChain.onConflictDoNothing).toHaveBeenCalledTimes(
      1,
    )

    // createId is called once for the tag row and once for the tagChannel row.
    expect(mocks.createId).toHaveBeenCalledTimes(2)

    expect(tagChain.values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "generated-id-1",
        name: "VIP",
        workspaceId: "ws-1",
      }),
    )
    expect(tagChannelChain.values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "generated-id-2",
        workspaceId: "ws-1",
        tagId: "tag-1",
        channelType: "messenger",
        integrationId: "int-1",
        externalLabelId: "ext-1",
      }),
    )
    expect(contactsToTagsChain.values).toHaveBeenCalledWith({
      contactId: "c-1",
      tagId: "tag-1",
    })
    expect(contactToTagChannelChain.values).toHaveBeenCalledWith({
      tagId: "tag-1",
      tagChannelId: "tc-1",
      contactInboxId: "ci-1",
    })
  })
})

describe("insertIfAbsent", () => {
  test("targets the (tagId, channelType, integrationId) conflict key", async () => {
    const chain = insertChain([])
    mocks.insert.mockReturnValue(chain)

    await tagChannelRepository.insertIfAbsent({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "zalo",
      integrationId: "int-1",
      externalLabelId: "VIP",
    })

    expect(chain.onConflictDoNothing).toHaveBeenCalledWith({
      target: ["tagId", "channelType", "integrationId"],
    })
  })
})

describe("insertOrFetch", () => {
  test("returns the inserted row when the insert wins", async () => {
    mocks.insert.mockReturnValueOnce(insertChain([{ id: "tc-1" }]))

    const result = await tagChannelRepository.insertOrFetch({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "messenger",
      integrationId: "int-1",
      externalLabelId: "ext-1",
    })

    expect(result).toEqual({ id: "tc-1" })
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })

  test("falls back to a refetch when the insert conflicts", async () => {
    mocks.insert.mockReturnValueOnce(insertChain([]))
    mocks.findFirst.mockResolvedValue({ id: "tc-existing" })

    const result = await tagChannelRepository.insertOrFetch({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "messenger",
      integrationId: "int-1",
      externalLabelId: "ext-1",
    })

    expect(result).toEqual({ id: "tc-existing" })
    expect(mocks.findFirst).toHaveBeenCalledTimes(1)
  })
})

describe("deleteLinksForChannel / deleteContactTagsForContacts", () => {
  test("no-ops without querying when the id list is empty", async () => {
    await tagChannelRepository.deleteLinksForChannel({
      tagChannelId: "tc-1",
      contactInboxIds: [],
    })
    await tagChannelRepository.deleteContactTagsForContacts({
      tagId: "tag-1",
      contactIds: [],
    })

    expect(mocks.deleteFn).not.toHaveBeenCalled()
  })

  test("deletes scoped to the given ids when non-empty", async () => {
    const chain = { where: vi.fn(() => Promise.resolve(undefined)) }
    mocks.deleteFn.mockReturnValue(chain)

    await tagChannelRepository.deleteLinksForChannel({
      tagChannelId: "tc-1",
      contactInboxIds: ["ci-1", "ci-2"],
    })

    expect(mocks.deleteFn).toHaveBeenCalled()
    expect(mocks.inArray).toHaveBeenCalledWith("contactInboxId", [
      "ci-1",
      "ci-2",
    ])
  })
})

describe("changed contact-tag links", () => {
  const labelInput = {
    workspaceId: "ws-1",
    channelType: "messenger",
    integrationId: "int-1",
    label: { externalLabelId: "ext-1", name: "VIP" },
    contactInbox: { id: "ci-1", contactId: "c-1" },
  }
  const upsertWith = (contactTagRows: unknown[]) => {
    mocks.insert
      .mockReturnValueOnce(insertChain([{ id: "tag-1" }]))
      .mockReturnValueOnce(insertChain([{ id: "tc-1" }]))
      .mockReturnValueOnce(insertChain(contactTagRows))
      .mockReturnValueOnce(insertChain([]))
  }

  test("upsertLabelMapping reports a newly inserted contact-tag link", async () => {
    upsertWith([{ contactId: "c-1" }])

    expect(await tagChannelRepository.upsertLabelMapping(labelInput)).toBe(true)
    expect(mocks.markContactTagsChanged).toHaveBeenCalledWith(
      ["c-1"],
      expect.anything(),
    )
  })

  test("upsertLabelMapping reports no change when the contact already had the tag", async () => {
    upsertWith([])

    expect(await tagChannelRepository.upsertLabelMapping(labelInput)).toBe(
      false,
    )
    expect(mocks.markContactTagsChanged).toHaveBeenCalledWith(
      [],
      expect.anything(),
    )
  })

  test("upsertLabelMapping reports no change when it exits early", async () => {
    mocks.insert.mockReturnValueOnce(insertChain([]))

    expect(await tagChannelRepository.upsertLabelMapping(labelInput)).toBe(
      false,
    )
  })

  test("deleteContactTagsForContacts resolves the contacts that really had the tag", async () => {
    mocks.deleteFn.mockReturnValue({
      where: vi.fn(() => ({
        returning: vi.fn(async () => [{ contactId: "c-2" }]),
      })),
    })

    expect(
      await tagChannelRepository.deleteContactTagsForContacts({
        tagId: "tag-1",
        contactIds: ["c-1", "c-2"],
      }),
    ).toEqual(["c-2"])
    expect(mocks.markContactTagsChanged).toHaveBeenCalledWith(
      ["c-2"],
      expect.anything(),
    )
  })

  test("deleteContactTagsForContacts resolves no contact for an empty id list", async () => {
    expect(
      await tagChannelRepository.deleteContactTagsForContacts({
        tagId: "tag-1",
        contactIds: [],
      }),
    ).toEqual([])
  })
})

describe("listContactInboxIdsForChannelPage", () => {
  test("pages by contactInboxId ascending, keyed off tagChannelId", async () => {
    mocks.findMany.mockResolvedValue([{ contactInboxId: "ci-1" }])

    const result = await tagChannelRepository.listContactInboxIdsForChannelPage(
      { tagChannelId: "tc-1", limit: 500 },
    )

    expect(result).toEqual([{ contactInboxId: "ci-1" }])
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { tagChannelId: { in: ["tc-1"] } },
      orderBy: { contactInboxId: "asc" },
      limit: 500,
      columns: { contactInboxId: true },
    })
  })

  test("adds the afterContactInboxId gt-filter when a cursor is passed", async () => {
    mocks.findMany.mockResolvedValue([])

    await tagChannelRepository.listContactInboxIdsForChannelPage({
      tagChannelId: "tc-1",
      afterContactInboxId: "ci-5",
      limit: 500,
    })

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        tagChannelId: { in: ["tc-1"] },
        contactInboxId: { gt: "ci-5" },
      },
      orderBy: { contactInboxId: "asc" },
      limit: 500,
      columns: { contactInboxId: true },
    })
  })
})

describe("deleteById", () => {
  test("deletes the tagChannel by its own id", async () => {
    const chain = { where: vi.fn(() => Promise.resolve(undefined)) }
    mocks.deleteFn.mockReturnValue(chain)

    await tagChannelRepository.deleteById({ id: "tc-1" })

    expect(mocks.deleteFn).toHaveBeenCalled()
    expect(mocks.eq).toHaveBeenCalledWith("id", "tc-1")
  })
})

describe("findByTagAndIntegration", () => {
  test("scopes the lookup by tagId, workspaceId, channelType, and integrationId", async () => {
    mocks.findFirst.mockResolvedValue({ id: "tc-1" })

    const result = await tagChannelRepository.findByTagAndIntegration({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "zalo",
      integrationId: "int-1",
    })

    expect(result).toEqual({ id: "tc-1" })
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        tagId: "tag-1",
        workspaceId: "ws-1",
        channelType: "zalo",
        integrationId: "int-1",
      },
    })
  })
})

describe("updateExternalLabelId", () => {
  test("updates only the row matching the given id", async () => {
    const where = vi.fn(() => Promise.resolve(undefined))
    const set = vi.fn(() => ({ where }))
    mocks.update.mockReturnValue({ set })

    await tagChannelRepository.updateExternalLabelId({
      id: "tc-1",
      externalLabelId: "new-label",
    })

    expect(set).toHaveBeenCalledWith({ externalLabelId: "new-label" })
    expect(mocks.eq).toHaveBeenCalledWith("id", "tc-1")
  })
})

describe("upsertByTagAndIntegration", () => {
  test("targets the (tagId, channelType, integrationId) conflict key and returns the row", async () => {
    const chain = insertChain([{ id: "tc-1", externalLabelId: "ext-1" }])
    mocks.insert.mockReturnValue(chain)

    const result = await tagChannelRepository.upsertByTagAndIntegration({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "zalo",
      integrationId: "int-1",
      externalLabelId: "ext-1",
    })

    expect(result).toEqual({ id: "tc-1", externalLabelId: "ext-1" })
    expect(chain.onConflictDoUpdate).toHaveBeenCalledWith({
      target: ["tagId", "channelType", "integrationId"],
      set: { externalLabelId: "ext-1" },
    })
  })
})

describe("listByTag", () => {
  test("scopes by tagId and workspaceId with no optional filters", async () => {
    mocks.findMany.mockResolvedValue([])

    await tagChannelRepository.listByTag({
      workspaceId: "ws-1",
      tagId: "tag-1",
    })

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { tagId: "tag-1", workspaceId: "ws-1" },
      columns: {
        id: true,
        channelType: true,
        integrationId: true,
        externalLabelId: true,
      },
    })
  })

  test("adds channelType/integrationId filters only when provided", async () => {
    mocks.findMany.mockResolvedValue([])

    await tagChannelRepository.listByTag({
      workspaceId: "ws-1",
      tagId: "tag-1",
      channelType: "messenger",
      integrationId: "int-1",
    })

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        tagId: "tag-1",
        workspaceId: "ws-1",
        channelType: "messenger",
        integrationId: "int-1",
      },
      columns: {
        id: true,
        channelType: true,
        integrationId: true,
        externalLabelId: true,
      },
    })
  })
})

describe("linkContactInbox", () => {
  test("inserts the ContactToTagChannel row with onConflictDoNothing", async () => {
    const onConflictDoNothing = vi.fn(() => Promise.resolve(undefined))
    const values = vi.fn(() => ({ onConflictDoNothing }))
    mocks.insert.mockReturnValue({ values })

    await tagChannelRepository.linkContactInbox({
      tagId: "tag-1",
      tagChannelId: "tc-1",
      contactInboxId: "ci-1",
    })

    expect(values).toHaveBeenCalledWith({
      tagId: "tag-1",
      tagChannelId: "tc-1",
      contactInboxId: "ci-1",
    })
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1)
  })
})

describe("unlinkContactInbox", () => {
  test("deletes scoped by tagChannelId AND contactInboxId", async () => {
    const chain = { where: vi.fn(() => Promise.resolve(undefined)) }
    mocks.deleteFn.mockReturnValue(chain)

    await tagChannelRepository.unlinkContactInbox({
      tagChannelId: "tc-1",
      contactInboxId: "ci-1",
    })

    expect(mocks.deleteFn).toHaveBeenCalled()
    expect(mocks.eq).toHaveBeenCalledWith("tagChannelId", "tc-1")
    expect(mocks.eq).toHaveBeenCalledWith("contactInboxId", "ci-1")
    expect(mocks.and).toHaveBeenCalledWith(
      { eq: ["tagChannelId", "tc-1"] },
      { eq: ["contactInboxId", "ci-1"] },
    )
  })
})

describe("listContactTagChannelRows", () => {
  test("inner-joins TagChannel + ContactInbox, scoped by tagId and contactId", async () => {
    const rows = [
      {
        tagChannelId: "tc-1",
        contactInboxId: "ci-1",
        channelType: "messenger",
        integrationId: "int-1",
        externalLabelId: "ext-1",
        sourceId: "src-1",
      },
    ]
    const chain = {
      from: vi.fn(() => chain),
      innerJoin: vi.fn(() => chain),
      where: vi.fn(() => Promise.resolve(rows)),
    }
    mocks.select.mockReturnValue(chain)

    const result = await tagChannelRepository.listContactTagChannelRows({
      tagId: "tag-1",
      contactId: "contact-1",
    })

    expect(result).toEqual(rows)
    expect(chain.innerJoin).toHaveBeenCalledTimes(2)
    expect(mocks.eq).toHaveBeenCalledWith("tagId", "tag-1")
    expect(mocks.eq).toHaveBeenCalledWith("contactId", "contact-1")
    expect(mocks.and).toHaveBeenCalledWith(
      { eq: ["tagId", "tag-1"] },
      { eq: ["contactId", "contact-1"] },
    )
  })
})

describe("listTaggedContactIdsPage", () => {
  test("pages by contactId ascending, keyed off tagId", async () => {
    mocks.findMany.mockResolvedValue([{ contactId: "contact-1" }])

    const result = await tagChannelRepository.listTaggedContactIdsPage({
      tagId: "tag-1",
      limit: 500,
    })

    expect(result).toEqual([{ contactId: "contact-1" }])
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { tagId: "tag-1" },
      orderBy: { contactId: "asc" },
      limit: 500,
      columns: { contactId: true },
    })
  })

  test("adds the afterContactId gt-filter when a cursor is passed", async () => {
    mocks.findMany.mockResolvedValue([])

    await tagChannelRepository.listTaggedContactIdsPage({
      tagId: "tag-1",
      afterContactId: "contact-5",
      limit: 500,
    })

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { tagId: "tag-1", contactId: { gt: "contact-5" } },
      orderBy: { contactId: "asc" },
      limit: 500,
      columns: { contactId: true },
    })
  })
})
