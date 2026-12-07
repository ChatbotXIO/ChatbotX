import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { adsConversionEventRepository } from "../src/repositories/ads-conversion-event/repository"
import {
  adsConversionEventModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
} from "../src/schema"

const NO_DEDUP_UNIQUE_INDEX = /no dedup unique index/

type Chain = {
  select: ReturnType<typeof vi.fn>
  from: ReturnType<typeof vi.fn>
  innerJoin: ReturnType<typeof vi.fn>
  where: ReturnType<typeof vi.fn>
  groupBy: ReturnType<typeof vi.fn>
  orderBy: ReturnType<typeof vi.fn>
  limit: ReturnType<typeof vi.fn>
}

function createQueryChain(result: unknown[]): Chain {
  const chain = {
    select: vi.fn(),
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    groupBy: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
  } satisfies Chain

  chain.select.mockReturnValue(chain)
  chain.from.mockReturnValue(chain)
  chain.innerJoin.mockReturnValue(chain)
  chain.where.mockReturnValue(chain)
  chain.groupBy.mockResolvedValue(result)
  chain.orderBy.mockReturnValue(chain)
  chain.limit.mockResolvedValue(result)

  return chain
}

describe("adsConversionEventRepository account filters", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("joins IntegrationWhatsapp when counting conversations for a selected account", async () => {
    const chain = createQueryChain([{ adId: "ad-1", conversations: 1 }])

    await adsConversionEventRepository.countCtwaConversationsByAd(
      {
        workspaceId: "ws-1",
        integrationWhatsappId: "iw-1",
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
      },
      { select: chain.select } as never,
    )

    expect(chain.innerJoin).toHaveBeenCalledWith(
      integrationWhatsappModel,
      expect.anything(),
    )
    expect(chain.innerJoin).toHaveBeenCalledTimes(2)
  })

  test("adds a where condition when counting conversion events for a selected account", async () => {
    const chain = createQueryChain([
      {
        adId: "ad-1",
        eventType: "lead",
        count: 1,
        purchaseValue: null,
      },
    ])

    await adsConversionEventRepository.countConversionEventsByAd(
      {
        workspaceId: "ws-1",
        integrationWhatsappId: "iw-1",
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
      },
      { select: chain.select } as never,
    )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(chain.groupBy).toHaveBeenCalled()
  })

  test("counts conversion events by CAPI status", async () => {
    const chain = createQueryChain([
      { capiStatus: "sent", count: 3 },
      { capiStatus: "failed", count: 1 },
    ])

    const result = await adsConversionEventRepository.countByCapiStatus(
      {
        workspaceId: "ws-1",
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
      },
      { select: chain.select } as never,
    )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(chain.groupBy).toHaveBeenCalled()
    expect(result).toEqual([
      { capiStatus: "sent", count: 3 },
      { capiStatus: "failed", count: 1 },
    ])
  })

  test("joins IntegrationWhatsapp when counting daily conversations for a selected account", async () => {
    const chain = createQueryChain([
      { date: "2026-08-01", adId: "ad-1", conversations: 1 },
    ])

    const result =
      await adsConversionEventRepository.countCtwaConversationsByDayAndAd(
        {
          workspaceId: "ws-1",
          integrationWhatsappId: "iw-1",
          since: new Date("2026-08-01T00:00:00.000Z"),
          until: new Date("2026-08-10T23:59:59.999Z"),
        },
        { select: chain.select } as never,
      )

    expect(chain.innerJoin).toHaveBeenCalledWith(
      integrationWhatsappModel,
      expect.anything(),
    )
    expect(chain.innerJoin).toHaveBeenCalledTimes(2)
    expect(chain.groupBy).toHaveBeenCalled()
    expect(result).toEqual([
      { date: "2026-08-01", adId: "ad-1", conversations: 1 },
    ])
  })

  test("groups daily conversion events by date, adId, and eventType", async () => {
    const chain = createQueryChain([
      { date: "2026-08-01", adId: "ad-1", eventType: "lead", count: 2 },
    ])

    const result =
      await adsConversionEventRepository.countConversionEventsByDayAndAd(
        {
          workspaceId: "ws-1",
          since: new Date("2026-08-01T00:00:00.000Z"),
          until: new Date("2026-08-10T23:59:59.999Z"),
        },
        { select: chain.select } as never,
      )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(chain.groupBy).toHaveBeenCalled()
    expect(result).toEqual([
      { date: "2026-08-01", adId: "ad-1", eventType: "lead", count: 2 },
    ])
  })

  test("adds a where condition when counting CAPI statuses for a selected account", async () => {
    const chain = createQueryChain([{ capiStatus: "sent", count: 3 }])

    await adsConversionEventRepository.countByCapiStatus(
      {
        workspaceId: "ws-1",
        integrationWhatsappId: "iw-1",
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
      },
      { select: chain.select } as never,
    )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(chain.groupBy).toHaveBeenCalled()
  })

  test("listExportSegmentRows resolves conversations via the shared ctwaRetarget predicate, keeping the same output shape", async () => {
    const chain = createQueryChain([
      {
        id: "ci-1",
        contactId: "c-1",
        contactName: "Ada",
        phoneNumber: "+84900000000",
        email: null,
        adId: "ad-1",
        occurredAt: new Date("2026-07-15T00:00:00.000Z"),
      },
    ])

    const result = await adsConversionEventRepository.listExportSegmentRows(
      {
        workspaceId: "ws-1",
        segment: "conversations",
        adId: "ad-1",
        since: new Date("2026-07-01T00:00:00.000Z"),
        until: new Date("2026-07-31T23:59:59.999Z"),
        limit: 50,
      },
      { select: chain.select } as never,
    )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(result).toEqual({
      rows: [
        {
          id: "ci-1",
          contactId: "c-1",
          contactName: "Ada",
          phoneNumber: "+84900000000",
          email: null,
          adId: "ad-1",
          occurredAt: new Date("2026-07-15T00:00:00.000Z"),
        },
      ],
      hasMore: false,
    })
  })

  test("listExportSegmentRows resolves leads/purchases via the shared ctwaRetarget predicate, keeping the same output shape", async () => {
    const chain = createQueryChain([
      {
        id: "ace-1",
        contactId: "c-2",
        contactName: "Bob",
        phoneNumber: "+84900000001",
        email: "bob@example.com",
        adId: "ad-2",
        occurredAt: new Date("2026-07-20T00:00:00.000Z"),
      },
    ])

    const result = await adsConversionEventRepository.listExportSegmentRows(
      {
        workspaceId: "ws-1",
        segment: "purchases",
        since: new Date("2026-07-01T00:00:00.000Z"),
        until: new Date("2026-07-31T23:59:59.999Z"),
        limit: 50,
      },
      { select: chain.select } as never,
    )

    expect(chain.where).toHaveBeenCalledWith(expect.anything())
    expect(result).toEqual({
      rows: [
        {
          id: "ace-1",
          contactId: "c-2",
          contactName: "Bob",
          phoneNumber: "+84900000001",
          email: "bob@example.com",
          adId: "ad-2",
          occurredAt: new Date("2026-07-20T00:00:00.000Z"),
        },
      ],
      hasMore: false,
    })
  })

  // Guards the `fetchLimit = input.limit + 1` over-fetch mechanic (repository.ts):
  // if a future edit reverted `fetchLimit` back to `input.limit`, `hasMore`
  // would become permanently `false` and every export would silently
  // truncate to one page — with the rest of the suite (which only exercises
  // exactly-`limit`-or-fewer results) still green.
  test("listExportSegmentRows (conversations) requests limit+1 rows and reports hasMore when the page is over-full", async () => {
    const overFullRows = Array.from({ length: 3 }, (_, i) => ({
      id: `ci-${i + 1}`,
      contactId: `c-${i + 1}`,
      contactName: `Contact ${i + 1}`,
      phoneNumber: `+8490000000${i}`,
      email: null,
      adId: "ad-1",
      occurredAt: new Date("2026-07-15T00:00:00.000Z"),
    }))
    const chain = createQueryChain(overFullRows)

    const result = await adsConversionEventRepository.listExportSegmentRows(
      {
        workspaceId: "ws-1",
        segment: "conversations",
        since: new Date("2026-07-01T00:00:00.000Z"),
        until: new Date("2026-07-31T23:59:59.999Z"),
        limit: 2,
      },
      { select: chain.select } as never,
    )

    expect(chain.limit).toHaveBeenCalledWith(3)
    expect(result.hasMore).toBe(true)
    expect(result.rows).toHaveLength(2)
    expect(result.rows.map((row) => row.id)).toEqual(["ci-1", "ci-2"])
  })

  test("listExportSegmentRows (leads/purchases) requests limit+1 rows and reports hasMore when the page is over-full", async () => {
    const overFullRows = Array.from({ length: 3 }, (_, i) => ({
      id: `ace-${i + 1}`,
      contactId: `c-${i + 1}`,
      contactName: `Contact ${i + 1}`,
      phoneNumber: `+8490000000${i}`,
      email: null,
      adId: "ad-2",
      occurredAt: new Date("2026-07-20T00:00:00.000Z"),
    }))
    const chain = createQueryChain(overFullRows)

    const result = await adsConversionEventRepository.listExportSegmentRows(
      {
        workspaceId: "ws-1",
        segment: "purchases",
        since: new Date("2026-07-01T00:00:00.000Z"),
        until: new Date("2026-07-31T23:59:59.999Z"),
        limit: 2,
      },
      { select: chain.select } as never,
    )

    expect(chain.limit).toHaveBeenCalledWith(3)
    expect(result.hasMore).toBe(true)
    expect(result.rows).toHaveLength(2)
    expect(result.rows.map((row) => row.id)).toEqual(["ace-1", "ace-2"])
  })
})

function createInsertChain(returningRows: unknown[]) {
  const onConflictDoNothing = vi.fn(() => ({
    returning: vi.fn().mockResolvedValue(returningRows),
  }))
  const values = vi.fn(() => ({ onConflictDoNothing }))
  const insert = vi.fn(() => ({ values }))
  return { insert, onConflictDoNothing }
}

describe("adsConversionEventRepository.insertIgnoreDuplicate — per-channel conflict target", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("targets the whatsapp partial unique index for channel='whatsapp'", async () => {
    const { insert, onConflictDoNothing } = createInsertChain([
      { id: "event-wa", channel: "whatsapp" },
    ])

    const result = await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "whatsapp",
        integrationWhatsappId: "iw-1",
        wabaId: "waba-1",
        source: "rule",
        eventType: "lead",
        ctwaClid: "clid-1",
        contactInboxId: "ci-1",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "src-1",
        capiStatus: "pending",
      } as never,
      { insert, execute: vi.fn() } as never,
    )

    expect(result).toEqual({ id: "event-wa", channel: "whatsapp" })
    expect(onConflictDoNothing).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [
          adsConversionEventModel.workspaceId,
          adsConversionEventModel.integrationWhatsappId,
          adsConversionEventModel.source,
          adsConversionEventModel.sourceEventId,
        ],
      }),
    )
  })

  test("targets the messenger partial unique index for channel='messenger'", async () => {
    const { insert, onConflictDoNothing } = createInsertChain([
      { id: "event-me", channel: "messenger" },
    ])

    await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "messenger",
        integrationMessengerId: "im-1",
        source: "rule",
        eventType: "lead",
        contactInboxId: "ci-1",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "src-2",
        capiStatus: "pending",
      } as never,
      { insert, execute: vi.fn() } as never,
    )

    expect(onConflictDoNothing).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [
          adsConversionEventModel.workspaceId,
          adsConversionEventModel.integrationMessengerId,
          adsConversionEventModel.source,
          adsConversionEventModel.sourceEventId,
        ],
      }),
    )
  })

  test("targets the instagram partial unique index for channel='instagram'", async () => {
    const { insert, onConflictDoNothing } = createInsertChain([
      { id: "event-ig", channel: "instagram" },
    ])

    await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "instagram",
        integrationInstagramId: "ig-1",
        source: "rule",
        eventType: "lead",
        contactInboxId: "ci-1",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "src-3",
        capiStatus: "pending",
      } as never,
      { insert, execute: vi.fn() } as never,
    )

    expect(onConflictDoNothing).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [
          adsConversionEventModel.workspaceId,
          adsConversionEventModel.integrationInstagramId,
          adsConversionEventModel.source,
          adsConversionEventModel.sourceEventId,
        ],
      }),
    )
  })

  test("dedup: a second insert of the same messenger row (same conflict target + values) returns null", async () => {
    // onConflictDoNothing resolving [] mirrors what Postgres returns when the
    // row already exists under the messenger partial unique index — the
    // insert is silently skipped rather than erroring.
    const { insert } = createInsertChain([])

    const result = await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "messenger",
        integrationMessengerId: "im-1",
        source: "rule",
        eventType: "lead",
        contactInboxId: "ci-1",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "src-2",
        capiStatus: "pending",
      } as never,
      { insert, execute: vi.fn() } as never,
    )

    expect(result).toBeNull()
  })

  test("dedup semantics: the same sourceEventId under whatsapp vs messenger channels targets two distinct partial unique indexes, so both can insert", async () => {
    const waChain = createInsertChain([{ id: "event-wa", channel: "whatsapp" }])
    await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "whatsapp",
        integrationWhatsappId: "iw-1",
        wabaId: "waba-1",
        source: "rule",
        eventType: "lead",
        ctwaClid: "clid-1",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "shared-source-event-id",
        capiStatus: "pending",
      } as never,
      { insert: waChain.insert, execute: vi.fn() } as never,
    )

    const meChain = createInsertChain([
      { id: "event-me", channel: "messenger" },
    ])
    await adsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: "ws-1",
        channel: "messenger",
        integrationMessengerId: "im-1",
        source: "rule",
        eventType: "lead",
        occurredAt: new Date("2026-08-10T00:00:00.000Z"),
        sourceEventId: "shared-source-event-id",
        capiStatus: "pending",
      } as never,
      { insert: meChain.insert, execute: vi.fn() } as never,
    )

    const waTarget = waChain.onConflictDoNothing.mock.calls[0][0].target
    const meTarget = meChain.onConflictDoNothing.mock.calls[0][0].target
    expect(waTarget).toContain(adsConversionEventModel.integrationWhatsappId)
    expect(meTarget).toContain(adsConversionEventModel.integrationMessengerId)
    expect(waTarget).not.toEqual(meTarget)
  })

  test("throws for a channel with no dedup unique index (facebook is a dead channel)", async () => {
    const { insert } = createInsertChain([])

    await expect(
      adsConversionEventRepository.insertIgnoreDuplicate(
        {
          workspaceId: "ws-1",
          channel: "facebook",
          source: "rule",
          eventType: "lead",
          occurredAt: new Date("2026-08-10T00:00:00.000Z"),
          sourceEventId: "src-4",
          capiStatus: "pending",
        } as never,
        { insert, execute: vi.fn() } as never,
      ),
    ).rejects.toThrow(NO_DEDUP_UNIQUE_INDEX)
  })
})

describe("adsConversionEventRepository.findAttributionsByAdReferral", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("messenger: one query joins IntegrationMessenger and returns every attributed chat with its integration", async () => {
    const rows = [
      {
        id: "ci-1",
        referral: { adId: "ad-1", source: "ADS" },
        integrationId: "im-1",
      },
      {
        id: "ci-2",
        referral: { adId: "ad-2", source: "ADS" },
        integrationId: "im-1",
      },
    ]
    const chain = createQueryChain([])
    chain.where.mockResolvedValue(rows)

    const result =
      await adsConversionEventRepository.findAttributionsByAdReferral(
        {
          workspaceId: "ws-1",
          channel: "messenger",
          contactInboxIds: ["ci-1", "ci-2"],
        },
        { select: chain.select } as never,
      )

    expect(result.map((row) => row.id)).toEqual(["ci-1", "ci-2"])
    expect(chain.select).toHaveBeenCalledTimes(1)
    expect(chain.innerJoin).toHaveBeenCalledWith(
      integrationMessengerModel,
      expect.anything(),
    )
  })

  test("messenger: the where clause pins ContactInbox.channel = 'messenger' (shared-inbox guard)", async () => {
    const chain = createQueryChain([])

    await adsConversionEventRepository.findAttributionsByAdReferral(
      {
        workspaceId: "ws-1",
        channel: "messenger",
        contactInboxIds: ["ci-1"],
      },
      { select: chain.select } as never,
    )

    // An IntegrationMessenger and IntegrationInstagram row may share an
    // inboxId, so the integration join alone cannot stop cross-channel
    // attribution — the channel predicate must be in the WHERE clause.
    const query = new PgDialect().sqlToQuery(
      chain.where.mock.calls[0][0] as never,
    )
    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.params).toContain("messenger")
  })

  test("instagram: joins IntegrationInstagram", async () => {
    const chain = createQueryChain([])
    chain.where.mockResolvedValue([
      {
        id: "ci-2",
        referral: { adId: "ad-2", source: "ADS" },
        integrationId: "ig-1",
      },
    ])

    const result =
      await adsConversionEventRepository.findAttributionsByAdReferral(
        {
          workspaceId: "ws-1",
          channel: "instagram",
          contactInboxIds: ["ci-2"],
        },
        { select: chain.select } as never,
      )

    expect(result).toHaveLength(1)
    expect(chain.innerJoin).toHaveBeenCalledWith(
      integrationInstagramModel,
      expect.anything(),
    )
  })

  test("no chats: no query", async () => {
    const chain = createQueryChain([])

    const result =
      await adsConversionEventRepository.findAttributionsByAdReferral(
        { workspaceId: "ws-1", channel: "messenger", contactInboxIds: [] },
        { select: chain.select } as never,
      )

    expect(result).toEqual([])
    expect(chain.select).not.toHaveBeenCalled()
  })
})

describe("adsConversionEventRepository.findAttributionsByContactInboxes", () => {
  test("no chats: no query", async () => {
    const chain = createQueryChain([])

    const result =
      await adsConversionEventRepository.findAttributionsByContactInboxes(
        { workspaceId: "ws-1", contactInboxIds: [] },
        { select: chain.select } as never,
      )

    expect(result).toEqual([])
    expect(chain.select).not.toHaveBeenCalled()
  })

  test("one query for any number of chats", async () => {
    const chain = createQueryChain([])

    await adsConversionEventRepository.findAttributionsByContactInboxes(
      { workspaceId: "ws-1", contactInboxIds: ["a", "b", "c"] },
      { select: chain.select } as never,
    )

    expect(chain.select).toHaveBeenCalledTimes(1)
  })
})

describe("adsConversionEventRepository.insertManyIgnoreDuplicate", () => {
  const row = (sourceEventId: string) => ({
    workspaceId: "ws-1",
    channel: "messenger" as const,
    integrationMessengerId: "im-1",
    source: "rule" as const,
    eventType: "lead" as const,
    occurredAt: new Date("2026-08-10T00:00:00.000Z"),
    sourceEventId,
    capiStatus: "pending" as const,
  })

  test("inserts in sourceEventId order whatever the order given, so overlapping batches lock in one order", async () => {
    const returning = vi.fn().mockResolvedValue([])
    const values = vi.fn(() => ({
      onConflictDoNothing: vi.fn(() => ({ returning })),
    }))
    const tx = { insert: vi.fn(() => ({ values })), execute: vi.fn() }

    await adsConversionEventRepository.insertManyIgnoreDuplicate(
      [row("rule-1-c"), row("rule-1-a"), row("rule-1-b")],
      tx as never,
    )

    const inserted = values.mock.calls[0]?.[0] as { sourceEventId: string }[]
    expect(inserted.map((r) => r.sourceEventId)).toEqual([
      "rule-1-a",
      "rule-1-b",
      "rule-1-c",
    ])
  })
})
