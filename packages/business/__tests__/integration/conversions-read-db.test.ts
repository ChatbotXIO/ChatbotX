// @vitest-environment node

/**
 * The Conversions read layer against a real database. Part one proves the SQL
 * classification and `classRank` of the destination inventory equal the code in
 * `setup-state.ts` on a matrix of real rows. Part two
 * reads a committed fixture through the service: the 3-way merge with an event
 * that finishes between two pages, `getEvent` before and after the working row
 * is pruned, and the overview with the stat/live split in a +05:45 zone.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied; run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { type DatabaseClient, db, eq } from "@chatbotx.io/database/client"
import {
  type ConversionDestinationRow,
  conversionDestinationRepository,
  conversionEventRepository,
  conversionStatRepository,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsConversionRuleModel,
  contactReferralEventModel,
  conversionEventModel,
  googleAdsConversionEventModel,
  type integrationMessengerModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { toMetaCapiHistoryRow } from "../../src/conversions/history-row"
import { conversionsService } from "../../src/conversions/service"
import {
  realDatabaseUrl,
  seedContactChat,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

type ListEventsInput = Omit<
  Parameters<typeof conversionsService.listEvents>[0],
  "includeEmailAndPhone"
> & { includeEmailAndPhone?: boolean }

/** `listEvents` with the caller's email and phone access spelled out (the service requires it). */
const listEvents = (input: ListEventsInput) =>
  conversionsService.listEvents({ includeEmailAndPhone: true, ...input })

import {
  buildDestinationFactsInput,
  classRankOf,
  deriveSetupState,
} from "../../src/conversions/setup-state"

const databaseUrl = realDatabaseUrl()

const DAY_MS = 86_400_000
const daysAgo = (days: number, from = new Date()) =>
  new Date(from.getTime() - days * DAY_MS)
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

let counter = 0
const unique = () => `${Date.now()}-${++counter}`

const seedReadWorkspace = async (tx: DatabaseClient, timezone = "UTC") => {
  const ownerId = await seedOwner(
    tx,
    `conversions-read-${unique()}@example.test`,
  )
  const workspaceId = await seedWorkspace(tx, {
    name: `conversions-read-${unique()}`,
    ownerId,
    timezone,
  })
  return { workspaceId, ownerId }
}

const seedMessenger = async (
  tx: DatabaseClient,
  workspaceId: string,
  overrides: Partial<typeof integrationMessengerModel.$inferInsert> = {},
) => {
  const inboxId = await seedInbox(tx, {
    name: "inbox",
    channel: "webchat",
    sourceId: `inbox-${unique()}`,
    workspaceId,
  })
  const integrationId = await seedMessengerIntegration(tx, {
    pageId: `page-${unique()}`,
    name: `Page ${counter}`,
    workspaceId,
    inboxId,
    datasetId: "dataset-1",
    hasCapiScope: true,
    ...overrides,
  })
  return { inboxId, integrationId, key: `meta:messenger:${inboxId}` }
}

const seedHistory = async (
  tx: DatabaseClient,
  workspaceId: string,
  key: string,
  status: "sent" | "failed",
  occurredAt: Date,
  overrides: Partial<typeof conversionEventModel.$inferInsert> = {},
) => {
  const [row] = await tx
    .insert(conversionEventModel)
    .values({
      id: `mc_par_${unique()}`,
      occurredAt,
      workspaceId,
      originStore: "adsConversion",
      originId: `${counter}`,
      platform: "meta",
      destinationKey: key,
      channel: "messenger",
      event: "purchase",
      providerEventName: "Purchase",
      source: "autoSend",
      rawSource: "rule",
      status,
      recordedAt: occurredAt,
      ...overrides,
    })
    .returning({ id: conversionEventModel.id })
  return row?.id ?? ""
}

/** A production send stamps the destination's last-sent column, as the terminal write does. */
const markSent = (
  tx: DatabaseClient,
  workspaceId: string,
  integrationId: string,
  sentAt: Date,
) =>
  metaCapiDestinationRepository.advanceLastSent(
    [{ channel: "messenger", workspaceId, integrationId, sentAt }],
    tx,
  )

describe.skipIf(!databaseUrl)(
  "SQL classification equals deriveSetupState",
  () => {
    type Scenario = {
      connection: "notConnected" | "reconnect" | "connected"
      rule: "none" | "enabled" | "disabled"
      events:
        | "none"
        | "sent"
        | "sentOld"
        | "failedHigh"
        | "failedLow"
        | "flowToday"
        | "flowRolledUp"
      extra:
        | "none"
        | "testMode"
        | "connectFailed"
        | "testFailed"
        | "testFailedThenSent"
        | "adCustomers"
    }

    const connections = ["notConnected", "reconnect", "connected"] as const
    const rules = ["none", "enabled", "disabled"] as const
    const eventCases = [
      "none",
      "sent",
      "sentOld",
      "failedHigh",
      "failedLow",
      "flowToday",
      "flowRolledUp",
    ] as const
    const extras = [
      "none",
      "testMode",
      "connectFailed",
      "testFailed",
      "testFailedThenSent",
      "adCustomers",
    ] as const

    const scenarios: Scenario[] = connections.flatMap((connection) =>
      rules.flatMap((rule) =>
        eventCases.flatMap((events) =>
          extras.map((extra) => ({ connection, rule, events, extra })),
        ),
      ),
    )

    const connectionColumns = {
      notConnected: { datasetId: null },
      reconnect: { hasCapiScope: false },
      connected: {},
    } as const

    const extraColumns = (extra: Scenario["extra"]) => {
      switch (extra) {
        case "testMode":
          return { capiTestEventCode: "TEST" }
        case "connectFailed":
          return {
            capiLastConnectFailedAt: daysAgo(1),
            capiLastConnectFailureCode: "failed" as const,
          }
        case "testFailed":
        case "testFailedThenSent":
          return {
            capiLastTestedAt: daysAgo(2),
            capiLastTestFailureCode: "testFailed" as const,
          }
        default:
          return {}
      }
    }

    test(`${scenarios.length} real destinations: classification, rank and every page agree with the code`, async () => {
      // Committed (the facts input reads the workspace outside any transaction) and removed again.
      const seeded = await seedReadWorkspace(db)
      const rolledUpAt = daysAgo(3)
      try {
        const tx = db
        const { workspaceId } = seeded
        for (const scenario of scenarios) {
          const destination = await seedMessenger(tx, workspaceId, {
            ...connectionColumns[scenario.connection],
            ...extraColumns(scenario.extra),
          })
          if (scenario.rule !== "none") {
            await tx.insert(adsConversionRuleModel).values({
              workspaceId,
              channel: "messenger",
              integrationMessengerId: destination.integrationId,
              eventType: "lead",
              trigger: { type: "tagApplied", tagIds: ["1"] },
              enabled: scenario.rule === "enabled",
            })
          }
          switch (scenario.events) {
            case "sent":
              await seedHistory(
                tx,
                workspaceId,
                destination.key,
                "sent",
                daysAgo(3),
              )
              await markSent(
                tx,
                workspaceId,
                destination.integrationId,
                daysAgo(3),
              )
              break
            case "sentOld":
              await seedHistory(
                tx,
                workspaceId,
                destination.key,
                "sent",
                daysAgo(45),
              )
              await markSent(
                tx,
                workspaceId,
                destination.integrationId,
                daysAgo(45),
              )
              break
            case "failedHigh":
              for (let index = 0; index < 20; index++) {
                await seedHistory(
                  tx,
                  workspaceId,
                  destination.key,
                  index < 4 ? "failed" : "sent",
                  hoursAgo(2),
                )
              }
              await markSent(
                tx,
                workspaceId,
                destination.integrationId,
                hoursAgo(2),
              )
              break
            case "failedLow":
              for (let index = 0; index < 19; index++) {
                await seedHistory(
                  tx,
                  workspaceId,
                  destination.key,
                  "failed",
                  hoursAgo(2),
                )
              }
              break
            // Today is not rolled up yet: the Meta CAPI working row (even pending) answers.
            case "flowToday":
              await db.insert(metaCapiEventModel).values({
                workspaceId,
                channel: "messenger",
                integrationId: destination.integrationId,
                contactInboxId: null,
                eventName: "Purchase",
                actionSource: "physical_store",
                userData: { em: ["hashed"] },
                source: "offline",
                sourceKey: `parity-${unique()}`,
                occurredAt: new Date(Date.now() - 60_000),
                capiStatus: "pending",
              })
              break
            // An earlier day is answered by the daily stats, once recomputed below.
            case "flowRolledUp":
              await seedHistory(
                tx,
                workspaceId,
                destination.key,
                "failed",
                rolledUpAt,
                { originStore: "metaCapi", source: "trigger" },
              )
              break
            default:
              break
          }
          if (scenario.extra === "testFailedThenSent") {
            await seedHistory(
              tx,
              workspaceId,
              destination.key,
              "sent",
              daysAgo(1),
            )
            await markSent(
              tx,
              workspaceId,
              destination.integrationId,
              daysAgo(1),
            )
          }
          if (scenario.extra === "adCustomers") {
            const { contactId, contactInboxId } = await seedContactChat(tx, {
              workspaceId,
              inboxId: destination.inboxId,
              sourceId: `ci-${unique()}`,
            })
            await tx.insert(contactReferralEventModel).values({
              workspaceId,
              contactId,
              contactInboxId,
              channel: "messenger",
              type: "ad",
              provider: "meta",
              occurredAt: daysAgo(2),
              dedupKey: `dedup-${unique()}`,
            })
          }
        }

        await conversionStatRepository.recomputeDay(
          {
            workspaceId,
            localDate: rolledUpAt.toISOString().slice(0, 10),
            timezone: "UTC",
          },
          tx,
        )
        const factsInput = await buildDestinationFactsInput(
          workspaceId,
          new Date(),
        )
        const rows: ConversionDestinationRow[] = []
        let after: Parameters<
          typeof conversionDestinationRepository.listInventory
        >[0]["after"]
        for (let guard = 0; guard < 20; guard++) {
          const page = await conversionDestinationRepository.listInventory(
            { ...factsInput, sort: "operational", limit: 50, after },
            tx,
          )
          rows.push(...page)
          const last = page.at(-1)
          if (page.length < 50 || !last) {
            break
          }
          after = {
            classRank: last.classRank,
            adCustomers30d: last.adCustomers30d,
            failures24h: last.failures24h,
            destinationKey: last.destinationKey,
          }
        }

        // A flow or trigger send counts as a sending source whether it is rolled up or from today,
        // as long as no rule is enabled (the probe is only asked then).
        const eventsByKey = new Map(
          rows.map((row) => [row.destinationKey, row] as const),
        )
        expect(eventsByKey.size).toBe(scenarios.length)
        expect(
          rows.filter((row) => row.hasMetaCapiEvent && row.enabledRules === 0),
        ).toHaveLength(
          scenarios.filter(
            (scenario) =>
              // The probe is only asked of connected destinations with no enabled rule.
              scenario.connection === "connected" &&
              scenario.rule !== "enabled" &&
              (scenario.events === "flowToday" ||
                scenario.events === "flowRolledUp"),
          ).length,
        )
        expect(rows).toHaveLength(scenarios.length)
        expect(new Set(rows.map((row) => row.destinationKey)).size).toBe(
          scenarios.length,
        )
        for (const row of rows) {
          const state = deriveSetupState(row)
          expect({ key: row.destinationKey, ...pick(row) }).toEqual({
            key: row.destinationKey,
            classification: state.classification,
            classRank: classRankOf(state.classification, row.adCustomers30d),
          })
        }
        // The scenarios cover every classification the matrix can reach.
        expect(new Set(rows.map((row) => row.classification))).toEqual(
          new Set([
            "notConnected",
            "needsAttention",
            "setupNotFinished",
            "waiting",
            "ready",
          ]),
        )
      } finally {
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, seeded.workspaceId))
        await db.delete(userModel).where(eq(userModel.id, seeded.ownerId))
      }
    })

    const pick = (row: ConversionDestinationRow) => ({
      classification: row.classification,
      classRank: row.classRank,
    })
  },
)

describe.skipIf(!databaseUrl)("conversions service on a real database", () => {
  let workspaceId: string
  let ownerId: string
  let destination: Awaited<ReturnType<typeof seedMessenger>>

  beforeAll(async () => {
    const seeded = await seedReadWorkspace(db, "Asia/Kathmandu")
    workspaceId = seeded.workspaceId
    ownerId = seeded.ownerId
    destination = await seedMessenger(db, workspaceId)
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  const insertWorking = async (occurredAt: Date) => {
    const [row] = await db
      .insert(metaCapiEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationId: destination.integrationId,
        contactInboxId: null,
        eventName: "Purchase",
        actionSource: "physical_store",
        userData: { em: ["hashed"] },
        source: "offline",
        sourceKey: `svc-${unique()}`,
        occurredAt,
        capiStatus: "pending",
        currency: "USD",
        value: "12.50",
      })
      .returning()
    return row as NonNullable<typeof row>
  }

  /** What the terminal-transition service does: the working row ends and its history row is written together. */
  const finish = async (id: string) => {
    await db.transaction(async (tx) => {
      const [event] = await tx
        .update(metaCapiEventModel)
        .set({ capiStatus: "sent", capiSentAt: new Date() })
        .where(eq(metaCapiEventModel.id, id))
        .returning()
      if (!event) {
        throw new Error("working row missing")
      }
      await conversionEventRepository.recordTerminal(
        toMetaCapiHistoryRow(
          event,
          { inboxId: destination.inboxId, contactId: null },
          new Date(),
        ),
        tx,
      )
    })
  }

  test("keyset pagination has no gaps or duplicates when all stores tie on occurredAt", async () => {
    const occurredAt = new Date("2026-12-03T09:00:00.000Z")
    const metaId = await seedHistory(
      db,
      workspaceId,
      destination.key,
      "sent",
      occurredAt,
      { id: `mc_tie_${unique()}`, originStore: "metaCapi", source: "offline" },
    )
    const autoId = await seedHistory(
      db,
      workspaceId,
      destination.key,
      "sent",
      occurredAt,
      { id: `ac_tie_${unique()}` },
    )
    const [google] = await db
      .insert(googleAdsConversionEventModel)
      .values({
        workspaceId,
        customerId: "1",
        conversionCustomerId: "1",
        conversionActionId: "10",
        conversionActionCategory: "PURCHASE",
        channel: "webchat",
        source: "flowStep",
        scopeId: `tie-${unique()}`,
        clickIdType: "gclid",
        clickId: `tie-${unique()}-abcdefghijklmnopqrstuvwxyz`,
        googleClickReceivedAt: occurredAt,
        occurredAt,
        transactionId: `tie-${unique()}`,
        uploadMethod: "dataManager",
        status: "processed",
        requestId: "tie",
        sentAt: occurredAt,
        attempt: 1,
        processingAttempts: 0,
      })
      .returning({ id: googleAdsConversionEventModel.id })
    const expected = new Set([metaId, autoId, `ga_${google?.id}`])
    const range = {
      workspaceId,
      from: new Date("2026-12-03T08:59:59.000Z"),
      to: new Date("2026-12-03T09:00:01.000Z"),
      limit: 2,
    }

    try {
      const first = await listEvents(range)
      const second = await listEvents({
        ...range,
        cursor: first.nextCursor ?? "",
      })
      const ids = [...first.items, ...second.items].map((item) => item.id)

      expect(ids).toHaveLength(3)
      expect(new Set(ids)).toEqual(expected)
      expect(second.nextCursor).toBeNull()
    } finally {
      // The rows are committed, so the tests after this one must not see them.
      for (const id of [metaId, autoId]) {
        await db
          .delete(conversionEventModel)
          .where(eq(conversionEventModel.id, id))
      }
      if (google) {
        await db
          .delete(googleAdsConversionEventModel)
          .where(eq(googleAdsConversionEventModel.id, google.id))
      }
    }
  })

  test("an event that finishes between two pages is returned once, across in-flight, history and Google", async () => {
    const base = new Date("2026-12-03T08:00:00.000Z")
    const live = await insertWorking(new Date(base.getTime() + 5000))
    const history = await Promise.all(
      [1, 2, 3].map(async (minute) => {
        const row = await insertWorking(
          new Date(base.getTime() - minute * 60_000),
        )
        await finish(row.id)
        return row
      }),
    )
    const [google] = await db
      .insert(googleAdsConversionEventModel)
      .values({
        workspaceId,
        customerId: "1",
        conversionCustomerId: "1",
        conversionActionId: "10",
        conversionActionCategory: "PURCHASE",
        channel: "webchat",
        source: "flowStep",
        scopeId: "scope",
        clickIdType: "gclid",
        clickId: `click-${unique()}-abcdefghijklmnopqrstuvwxyz`,
        googleClickReceivedAt: base,
        occurredAt: new Date(base.getTime() + 2000),
        transactionId: `tx-${unique()}`,
        uploadMethod: "dataManager",
        status: "processed",
        requestId: "r",
        sentAt: base,
        attempt: 1,
        processingAttempts: 0,
      })
      .returning({ id: googleAdsConversionEventModel.id })
    const range = {
      from: new Date("2026-12-03T00:00:00.000Z"),
      to: new Date("2026-12-03T23:59:59.000Z"),
    }

    const first = await listEvents({
      workspaceId,
      ...range,
      limit: 2,
    })
    expect(first.items.map((item) => item.id)).toEqual([
      `mc_${live.id}`,
      `ga_${google?.id}`,
    ])
    expect(first.items[0]?.status).toBe("queued")

    // The working event ends before the second page is read.
    await finish(live.id)
    const second = await listEvents({
      workspaceId,
      ...range,
      limit: 2,
      cursor: first.nextCursor ?? "",
    })
    const third = await listEvents({
      workspaceId,
      ...range,
      limit: 2,
      cursor: second.nextCursor ?? "",
    })

    const ids = [...first.items, ...second.items, ...third.items].map(
      (item) => item.id,
    )
    expect(ids).toEqual([
      `mc_${live.id}`,
      `ga_${google?.id}`,
      ...history.map((row) => `mc_${row.id}`),
    ])
    expect(third.nextCursor).toBeNull()

    // Unfiltered it is the same list, and a status filter reads the finished row from history.
    const sent = await listEvents({
      workspaceId,
      ...range,
      status: "sent",
      platform: "meta",
    })
    expect(sent.items.map((item) => item.id)).toEqual(
      [live, ...history].map((row) => `mc_${row.id}`),
    )
    expect(sent.items[0]).toMatchObject({
      platform: "meta",
      destination: {
        key: destination.key,
        kind: "messengerPage",
        name: expect.stringContaining("Page"),
      },
      value: "12.50",
    })
  })

  test("getEvent answers from the working row, then from history after the prune", async () => {
    const row = await insertWorking(new Date("2026-12-02T08:00:00.000Z"))
    await finish(row.id)

    expect(
      await conversionsService.getEvent({ workspaceId, id: `mc_${row.id}` }),
    ).toMatchObject({
      status: "sent",
    })
    await db.delete(metaCapiEventModel).where(eq(metaCapiEventModel.id, row.id))
    expect(
      await conversionsService.getEvent({ workspaceId, id: `mc_${row.id}` }),
    ).toMatchObject({
      id: `mc_${row.id}`,
      status: "sent",
      destination: { key: destination.key },
    })
    await expect(
      conversionsService.getEvent({ workspaceId: "1", id: `mc_${row.id}` }),
    ).rejects.toMatchObject({ code: "eventNotFound" })
  })

  test("the overview adds the rolled-up days to today's live rows in the workspace zone", async () => {
    // 2026-12-04 20:00 UTC is already 2026-12-05 01:45 in Kathmandu.
    const now = new Date("2026-12-04T20:00:00.000Z")
    const sentYesterday = new Date("2026-12-04T10:00:00.000Z")
    const sentToday = new Date("2026-12-04T19:00:00.000Z")
    for (const [index, occurredAt] of [
      sentYesterday,
      sentYesterday,
      sentToday,
    ].entries()) {
      await seedHistory(
        db,
        workspaceId,
        destination.key,
        index === 1 ? "failed" : "sent",
        occurredAt,
        {
          value: "10",
          currency: "NPR",
        },
      )
    }
    await conversionStatRepository.recomputeDay({
      workspaceId,
      localDate: "2026-12-04",
      timezone: "Asia/Kathmandu",
    })
    const { vi } = await import("vitest")
    vi.useFakeTimers({ now, toFake: ["Date"] })
    try {
      const overview = await conversionsService.getOverview({
        workspaceId,
        from: "2026-12-04",
        to: "2026-12-05",
        destinationKeys: [destination.key],
      })

      expect(overview.range.timezone).toBe("Asia/Kathmandu")
      // Both of the 4th (UTC 10:00 is the 4th locally) from the stats, the 19:00 UTC one (the 5th locally) live.
      expect(overview.series).toEqual([
        {
          date: "2026-12-04",
          counts: expect.objectContaining({ sent: 1, failed: 1 }),
        },
        { date: "2026-12-05", counts: expect.objectContaining({ sent: 1 }) },
      ])
      expect(overview.totals.counts).toMatchObject({ sent: 2, failed: 1 })
      expect(overview.totals.values).toEqual([{ currency: "NPR", value: "20" }])
      expect(overview.sources.every((source) => source.status === "ok")).toBe(
        true,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  test("destinations: lifetime counts come from the stats and the page carries the integration id", async () => {
    await conversionStatRepository.recomputeDay({
      workspaceId,
      localDate: "2026-12-04",
      timezone: "Asia/Kathmandu",
    })

    const page = await conversionsService.listDestinations({ workspaceId })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      destinationKey: destination.key,
      platform: "meta",
      channel: "messenger",
      integrationId: destination.integrationId,
      lifetime: { sent: expect.any(Number), failed: expect.any(Number) },
    })
  })
})
