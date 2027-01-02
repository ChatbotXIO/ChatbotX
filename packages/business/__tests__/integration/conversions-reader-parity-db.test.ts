// @vitest-environment node

/**
 * TEST-02: the readers moved to the Conversions history against the old
 * working-table reads (kept in the repository as the oracle), on one canonical
 * fixture; and the working-table prune against a real database.
 *
 * Do not run this next to a live dev worker or builder on the same database:
 * it rewrites the global `ConversionHistoryBackfill` row while it runs (and
 * restores it afterwards), which the readers and the prune of a running process
 * would observe, and the prune fixtures are committed for the duration.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions migrations
 * applied. The global backfill state rows are saved and restored around it.
 */

import { type DatabaseClient, db, eq, sql } from "@chatbotx.io/database/client"
import {
  applyContactFilter,
  buildCtwaSegmentContactExists,
} from "@chatbotx.io/database/queries"
import {
  adsConversionEventRepository,
  contactConversionRepository,
  conversionEventRepository,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  contactConversionModel,
  contactModel,
  conversionEventModel,
  conversionHistoryBackfillModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { minIdAtOrAfter } from "@chatbotx.io/utils"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { relationsFilterToSQL } from "../../../database/src/relations-filter"
import {
  realDatabaseUrl,
  seedContactChat,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

// The prune fixtures are dated 1990-2001; nothing else writes before this.
const FIXTURE_CHUNK_CUTOFF = "2005-01-01T00:00:00Z"

const databaseUrl = realDatabaseUrl()

const {
  readAdsExportPage,
  readDeliveryCounts,
  readFunnelEvents,
  readFunnelEventsByDay,
} = await import("../../src/ads-conversion/history-readers")
const { countParityMismatches, parityTotals } = await import(
  "../../src/ads-conversion/reader-parity"
)
const { getCtwaFunnelInput } = await import("../../src/ads-conversion/schema")
const { toAdsConversionHistoryRow, toMetaCapiHistoryRow } = await import(
  "../../src/conversions/history-row"
)
const { pruneConversionWorkingTables } = await import(
  "../../src/conversions/working-table-prune"
)
const { getManualEvent } = await import(
  "../../src/meta-conversions/manual-event"
)
const { retryMetaCapiEvent } = await import("../../src/meta-conversions/retry")
const {
  findWorkspaceEventOrFail,
  listRetargetContacts,
  resolveRetargetSource,
} = await import("../../src/ads-conversion/event-reads")
const { resetHistoryReadiness } = await import(
  "../../src/conversions/history-readiness"
)

const DAY_MS = 86_400_000
let counter = 0
const unique = () => `${Date.now()}-${++counter}`

type Destination = {
  channel: "messenger" | "instagram"
  integrationId: string
  inboxId: string
}

type Seed = {
  workspaceId: string
  messengerA: Destination
  messengerB: Destination
  instagram: Destination
  contactA: { contactId: string; contactInboxId: string }
  contactI: { contactId: string; contactInboxId: string }
  contactGone: { contactId: string; contactInboxId: string }
}

describe.skipIf(!databaseUrl)(
  "conversions reader parity and prune (database)",
  () => {
    const userIds: string[] = []
    const workspaceIds: string[] = []
    let savedBackfillState: (typeof conversionHistoryBackfillModel.$inferSelect)[] =
      []

    const newWorkspace = async (timezone = "UTC"): Promise<string> => {
      const ownerId = await seedOwner(db, `parity-${unique()}@example.test`)
      userIds.push(ownerId)
      const workspaceId = await seedWorkspace(db, {
        name: `parity-${unique()}`,
        ownerId,
        timezone,
      })
      workspaceIds.push(workspaceId)
      return workspaceId
    }

    const newInbox = (
      workspaceId: string,
      channel: "messenger" | "instagram",
    ): Promise<string> =>
      seedInbox(db, {
        name: "parity",
        channel,
        sourceId: `parity-${unique()}`,
        workspaceId,
      })

    const newMessenger = async (workspaceId: string): Promise<Destination> => {
      const inboxId = await newInbox(workspaceId, "messenger")
      const integrationId = await seedMessengerIntegration(db, {
        pageId: `page-${unique()}`,
        name: "parity",
        workspaceId,
        inboxId,
        datasetId: "ds-1",
        hasCapiScope: true,
      })
      return { channel: "messenger", integrationId, inboxId }
    }

    const newInstagram = async (workspaceId: string): Promise<Destination> => {
      const inboxId = await newInbox(workspaceId, "instagram")
      const [integration] = await db
        .insert(integrationInstagramModel)
        .values({
          auth: {},
          conversationStarters: [],
          persistentMenus: [],
          igId: `ig-${unique()}`,
          pageId: `page-${unique()}`,
          username: "parity",
          name: "parity",
          workspaceId,
          inboxId,
        })
        .returning({ id: integrationInstagramModel.id })
      return {
        channel: "instagram",
        integrationId: integration?.id ?? "",
        inboxId,
      }
    }

    const newContact = (
      workspaceId: string,
      destination: Destination,
      name: string,
    ) =>
      seedContactChat(db, {
        workspaceId,
        inboxId: destination.inboxId,
        sourceId: `psid-${unique()}`,
        channel: destination.channel,
        contact: {
          firstName: name,
          email: `${name}-${unique()}@x.test`,
        },
        contactInbox: { referral: { adId: "ad-1", source: "ADS" } },
      })

    /** A working Auto send row and, unless it is pending, its history row (as the terminal transition writes it). */
    const addAdsEvent = async (
      s: Seed,
      destination: Destination,
      contact: Seed["contactA"] | null,
      over: Partial<typeof adsConversionEventModel.$inferInsert> & {
        occurredAt: Date
      },
    ) => {
      const [event] = await db
        .insert(adsConversionEventModel)
        .values({
          workspaceId: s.workspaceId,
          channel: destination.channel,
          ...(destination.channel === "messenger"
            ? { integrationMessengerId: destination.integrationId }
            : { integrationInstagramId: destination.integrationId }),
          source: "rule",
          eventType: "lead",
          adId: "ad-1",
          contactInboxId: contact?.contactInboxId ?? null,
          sourceEventId: `src-${unique()}`,
          capiStatus: "sent",
          ...over,
        })
        .returning()
      if (event && event.capiStatus !== "pending") {
        await conversionEventRepository.recordTerminal(
          toAdsConversionHistoryRow(
            event,
            {
              inboxId: destination.inboxId,
              contactId: contact?.contactId ?? null,
            },
            event.updatedAt,
          ),
        )
      }
      return event
    }

    const addWhatsappAutomaticEvent = async (s: Seed, occurredAt: Date) => {
      const inboxId = await seedInbox(db, {
        name: "parity",
        channel: "whatsapp",
        sourceId: `parity-${unique()}`,
        workspaceId: s.workspaceId,
      })
      const [integration] = await db
        .insert(integrationWhatsappModel)
        .values({
          auth: {},
          phoneNumberId: `pn-${unique()}`,
          wabaId: "waba-1",
          businessId: "biz-1",
          name: "parity",
          displayPhoneNumber: "+84 90",
          workspaceId: s.workspaceId,
          inboxId,
        })
        .returning({ id: integrationWhatsappModel.id })
      const [event] = await db
        .insert(adsConversionEventModel)
        .values({
          workspaceId: s.workspaceId,
          channel: "whatsapp",
          integrationWhatsappId: integration?.id ?? "",
          wabaId: "waba-1",
          ctwaClid: `clid-${unique()}`,
          source: "automatic",
          eventType: "lead",
          occurredAt,
          sourceEventId: `src-${unique()}`,
          capiStatus: "sent",
        })
        .returning()
      if (event) {
        await conversionEventRepository.recordTerminal(
          toAdsConversionHistoryRow(
            event,
            { inboxId, contactId: null },
            event.updatedAt,
          ),
        )
      }
    }

    /** The canonical fixture: two Messenger pages and an Instagram account, one ad on both channels. */
    const seed = async (timezone = "Asia/Kathmandu"): Promise<Seed> => {
      const workspaceId = await newWorkspace(timezone)
      const messengerA = await newMessenger(workspaceId)
      const messengerB = await newMessenger(workspaceId)
      const instagram = await newInstagram(workspaceId)
      const s: Seed = {
        workspaceId,
        messengerA,
        messengerB,
        instagram,
        contactA: await newContact(workspaceId, messengerA, "ada"),
        contactI: await newContact(workspaceId, instagram, "ivy"),
        contactGone: await newContact(workspaceId, messengerB, "gone"),
      }
      const at = (iso: string) => new Date(iso)
      // +05:45: 18:14:59Z is 23:59:59 on 08-10 local, 18:15:00Z is 00:00 on 08-11.
      await addAdsEvent(s, messengerA, s.contactA, {
        occurredAt: at("2026-08-10T18:14:59Z"),
      })
      await addAdsEvent(s, messengerA, s.contactA, {
        occurredAt: at("2026-08-10T18:15:00Z"),
        eventType: "purchase",
        value: "25.5",
        currency: "USD",
      })
      await addAdsEvent(s, messengerA, s.contactA, {
        occurredAt: at("2026-08-10T10:00:00Z"),
        eventType: "orderShipped",
        adId: "ad-2",
      })
      await addAdsEvent(s, messengerB, s.contactGone, {
        occurredAt: at("2026-08-10T11:00:00Z"),
        eventType: "purchase",
        value: "10",
        currency: "USD",
        capiStatus: "failed",
      })
      await addAdsEvent(s, messengerB, null, {
        occurredAt: at("2026-08-10T12:00:00Z"),
        adId: null,
        capiStatus: "skipped_no_scope",
      })
      await addAdsEvent(s, instagram, s.contactI, {
        occurredAt: at("2026-08-10T13:00:00Z"),
        capiStatus: "skipped_region",
      })
      await addAdsEvent(s, instagram, s.contactI, {
        occurredAt: at("2026-08-10T14:00:00Z"),
        eventType: "purchase",
        value: "4.25",
        currency: "USD",
      })
      // Still pending: no history row yet. It is recent, inside the window Meta accepts:
      // the pending redrive job is global (other files run it), and it ends every
      // pending row older than that window as failed, which would turn this row into
      // a terminal one mid-run.
      await addAdsEvent(s, messengerA, s.contactA, {
        occurredAt: new Date(Date.now() - 60 * 60_000),
        capiStatus: "pending",
      })
      // Outside the range.
      await addAdsEvent(s, messengerA, s.contactA, {
        occurredAt: at("2026-07-01T00:00:00Z"),
      })
      // A contact that is deleted afterwards.
      await db
        .delete(contactModel)
        .where(eq(contactModel.id, s.contactGone.contactId))
      return s
    }

    const range = {
      since: new Date("2026-08-01T00:00:00Z"),
      until: new Date("2026-08-31T23:59:59.999Z"),
    }
    // The same range extended to the recent pending row: only the reads that must
    // count the in-flight row use it. The daily funnels stay on August, as the
    // recent row would add today's day to their series.
    const rangeWithInFlight = {
      ...range,
      until: new Date(Date.now() + 24 * 60 * 60_000),
    }

    beforeAll(async () => {
      savedBackfillState = await db
        .select()
        .from(conversionHistoryBackfillModel)
    })

    afterAll(async () => {
      await db.delete(conversionHistoryBackfillModel)
      if (savedBackfillState.length > 0) {
        await db
          .insert(conversionHistoryBackfillModel)
          .values(savedBackfillState)
      }
      for (const id of workspaceIds) {
        await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
      }
      for (const id of userIds) {
        await db.delete(userModel).where(eq(userModel.id, id))
      }
      // The prune fixtures are dated 1990-2001 and leave empty chunks behind,
      // which would change the plans other suites assert: drop only the chunks
      // that end before 2005. A fixed cutoff far below any other suite's data
      // keeps the lock footprint on chunks no concurrent file touches (a
      // relative `now() - 13 months` cutoff also took chunks other files were
      // writing and deadlocked in a parallel run).
      await db.execute(
        sql`SELECT drop_chunks('"ConversionEvent"'::regclass, older_than => ${FIXTURE_CHUNK_CUTOFF}::timestamptz)`,
      )
    })

    describe("reader parity", () => {
      let s: Seed

      beforeAll(async () => {
        s = await seed()
        // Meta's automatic WhatsApp event: ad-caused by its click id, with no ad
        // id. Here only, so the other suites' fixture keeps its counts.
        await addWhatsappAutomaticEvent(s, new Date("2026-08-10T15:00:00Z"))
        // The history readers answer once the backfill is done (restored afterwards).
        resetHistoryReadiness()
        await db.delete(conversionHistoryBackfillModel)
        await db
          .insert(conversionHistoryBackfillModel)
          .values({ store: "adsConversion", doneAt: new Date() })
      })

      const filters = (): [string, Record<string, unknown>][] => [
        ["the WhatsApp default", {}],
        ["all channels", { allChannels: true }],
        ["messenger", { channel: "messenger" }],
        ["instagram", { channel: "instagram" }],
        ["facebook", { channel: "facebook" }],
        [
          "a messenger integration list",
          {
            channel: "messenger",
            integrationIds: [
              s.messengerA.integrationId,
              s.messengerB.integrationId,
            ],
          },
        ],
        [
          "one messenger page by list",
          {
            channel: "messenger",
            integrationIds: [s.messengerB.integrationId],
          },
        ],
        [
          "a single messenger id with its channel",
          {
            channel: "messenger",
            integrationMessengerId: s.messengerA.integrationId,
          },
        ],
        [
          "an instagram id without its channel",
          { integrationInstagramId: s.instagram.integrationId },
        ],
        [
          "ids of two integrations",
          {
            channel: "messenger",
            integrationMessengerId: s.messengerA.integrationId,
            integrationInstagramId: s.instagram.integrationId,
          },
        ],
        [
          "an integration of another workspace",
          { channel: "messenger", integrationIds: ["1"] },
        ],
      ]

      const parse = (extra: Record<string, unknown>, timezone?: string) =>
        getCtwaFunnelInput.parse({
          workspaceId: s.workspaceId,
          ...range,
          timezone,
          ...extra,
        })

      const funnelTotals = (
        rows: Awaited<ReturnType<typeof readFunnelEvents>>,
      ) =>
        parityTotals(
          rows,
          (row) => `${row.adId ?? ""}|${row.eventType}|${row.channel ?? ""}`,
          (row) => [row.count, Number(row.purchaseValue ?? 0)],
        )

      test("the funnel counts and values equal the working-table read for every filter, organic rows excluded", async () => {
        for (const [, extra] of filters()) {
          const parsed = parse(extra)
          const [history, legacy] = await Promise.all([
            readFunnelEvents(parsed),
            adsConversionEventRepository.countConversionEventsByAd(parsed),
          ])
          expect(
            countParityMismatches(funnelTotals(history), funnelTotals(legacy)),
          ).toBe(0)
        }
        // The fixture is not vacuous: the all-channels read saw both channels.
        const all = await readFunnelEvents(parse({ allChannels: true }))
        expect(new Set(all.map((row) => row.channel))).toEqual(
          new Set(["whatsapp", "messenger", "instagram"]),
        )
        // The WhatsApp row names no ad and still counts; the Messenger row
        // without one is organic and does not.
        expect(all.some((row) => row.adId === null)).toBe(true)
        expect(
          all.some((row) => row.adId === null && row.channel !== "whatsapp"),
        ).toBe(false)
      })

      test.each([
        "Asia/Kathmandu",
        "UTC",
      ])("the daily funnel equals the working-table read around the %s day boundary", async (timezone) => {
        for (const [, extra] of filters()) {
          const parsed = parse(extra, timezone)
          const [history, legacy] = await Promise.all([
            readFunnelEventsByDay(parsed),
            adsConversionEventRepository.countConversionEventsByDayAndAd(
              parsed,
            ),
          ])
          const totals = (rows: typeof history) =>
            parityTotals(
              rows,
              (row) =>
                `${row.date}|${row.adId ?? ""}|${row.eventType}|${row.channel ?? ""}`,
              (row) => [row.count],
            )
          expect(countParityMismatches(totals(history), totals(legacy))).toBe(0)
        }
        const days = await readFunnelEventsByDay(
          parse({ channel: "messenger" }, timezone),
        )
        // Kathmandu splits the two events 1 s apart onto different days; UTC keeps them together.
        expect(new Set(days.map((row) => row.date)).size).toBe(
          timezone === "UTC" ? 1 : 2,
        )
      })

      test("the delivery summary equals the working-table read, every terminal status and the pending row", async () => {
        for (const [, extra] of filters()) {
          const parsed = parse({ ...extra, until: rangeWithInFlight.until })
          const [history, legacy] = await Promise.all([
            readDeliveryCounts(parsed),
            adsConversionEventRepository.countByCapiStatus(parsed),
          ])
          const totals = (rows: typeof history) =>
            parityTotals(
              rows,
              (row) => row.capiStatus,
              (row) => [row.count],
            )
          expect(countParityMismatches(totals(history), totals(legacy))).toBe(0)
        }
        const all = await readDeliveryCounts(
          parse({ allChannels: true, until: rangeWithInFlight.until }),
        )
        // The history path and the working-table path are both in the message: a flake
        // here is a status missing from one of them, and which one says where to look.
        const workingTable =
          await adsConversionEventRepository.countByCapiStatus(
            parse({ allChannels: true, until: rangeWithInFlight.until }),
          )
        expect(
          new Set(all.map((row) => row.capiStatus)),
          `history: ${JSON.stringify(all)}; working table: ${JSON.stringify(workingTable)}`,
        ).toEqual(
          new Set([
            "sent",
            "failed",
            "skipped_no_scope",
            "skipped_region",
            "pending",
          ]),
        )
      })

      const collect = async (
        read: (afterId?: string) => Promise<{
          rows: { id: string }[]
          hasMore: boolean
        }>,
      ): Promise<string[]> => {
        const ids: string[] = []
        let afterId: string | undefined
        for (let page = 0; page < 20; page++) {
          const result = await read(afterId)
          ids.push(...result.rows.map((row) => row.id))
          afterId = result.rows.at(-1)?.id
          if (!(result.hasMore && afterId)) {
            break
          }
        }
        return ids
      }

      test.each([
        ["leads", {}],
        ["purchases", {}],
        ["leads", { channel: "messenger" }],
        ["purchases", { adId: "ad-1" }],
        ["leads", { integrationMessengerId: "A" }],
      ] as const)("the %s export (%j) returns the same contacts as the working-table read, across pages", async (segment, extra) => {
        const scope =
          "integrationMessengerId" in extra
            ? { integrationMessengerId: s.messengerA.integrationId }
            : extra
        const input = {
          workspaceId: s.workspaceId,
          ...rangeWithInFlight,
          segment,
          ...scope,
        }
        const fromHistory = await collect((afterId) =>
          readAdsExportPage({ ...input, limit: 1, afterId }),
        )
        const fromWorkingTable = await collect((afterId) =>
          adsConversionEventRepository.listExportSegmentRows({
            ...input,
            limit: 1,
            afterId,
          }),
        )

        // Both include the conversion that is still pending.
        expect(fromHistory.sort()).toEqual(fromWorkingTable.sort())
        // The deleted contact is dropped by both.
        expect(fromHistory.length).toBeGreaterThan(0)
      })

      test("the all-channels export carries each row's channel", async () => {
        const page = await readAdsExportPage({
          workspaceId: s.workspaceId,
          ...range,
          segment: "leads",
          withChannel: true,
          limit: 10,
        })

        expect(new Set(page.rows.map((row) => row.channel))).toEqual(
          new Set(["messenger", "instagram"]),
        )
      })

      test("an export cursor missing from history is an error, not a silent restart", async () => {
        await expect(
          readAdsExportPage({
            workspaceId: s.workspaceId,
            ...range,
            segment: "leads",
            afterId: "1",
            limit: 10,
          }),
        ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 400 })
      })

      test("a deleted integration keeps its history (the working rows cascade away): the one intended difference", async () => {
        const spare = await newMessenger(s.workspaceId)
        const contact = await newContact(s.workspaceId, spare, "spare")
        await addAdsEvent(s, spare, contact, {
          occurredAt: new Date("2026-08-12T10:00:00Z"),
          adId: "ad-spare",
        })
        await db
          .delete(integrationMessengerModel)
          .where(eq(integrationMessengerModel.id, spare.integrationId))
        const parsed = parse({ allChannels: true })

        const history = (await readFunnelEvents(parsed)).filter(
          (row) => row.adId === "ad-spare",
        )
        const legacy = (
          await adsConversionEventRepository.countConversionEventsByAd(parsed)
        ).filter((row) => row.adId === "ad-spare")

        expect(history).toHaveLength(1)
        expect(legacy).toHaveLength(0)
      })
    })

    describe("working-table prune", () => {
      let s: Seed
      // Far in the past, so no row of another test or workspace can qualify: the
      // prune is global.
      const pruneNow = new Date("2001-01-01T10:00:00Z")

      beforeAll(async () => {
        s = await seed()
      })

      beforeEach(async () => {
        vi.stubEnv("CONVERSION_READER_PARITY", "confirmed")
        await db.delete(conversionHistoryBackfillModel)
        await db.insert(conversionHistoryBackfillModel).values([
          { store: "metaCapi", doneAt: new Date() },
          { store: "adsConversion", doneAt: new Date() },
        ])
      })

      afterEach(() => {
        vi.unstubAllEnvs()
      })

      const metaRow = async (
        over: Partial<typeof metaCapiEventModel.$inferInsert>,
        options: {
          withHistory?: boolean
          endedDaysAgo: number
          /** Dates the row at this instant instead (a row a reader looks up by its id). */
          at?: Date
          client?: DatabaseClient
        },
      ) => {
        const client = options.client ?? db
        const ended =
          options.at ??
          new Date(pruneNow.getTime() - options.endedDaysAgo * DAY_MS)
        const [event] = await client
          .insert(metaCapiEventModel)
          .values({
            workspaceId: s.workspaceId,
            channel: "messenger",
            integrationId: s.messengerA.integrationId,
            contactInboxId: s.contactA.contactInboxId,
            eventName: "Purchase",
            actionSource: "business_messaging",
            source: "manual",
            sourceKey: `key-${unique()}`,
            occurredAt: ended,
            capiStatus: "sent",
            capiSentAt: ended,
            userData: null,
            createdAt: ended,
            updatedAt: ended,
            ...over,
          })
          .returning()
        if (event && options.withHistory !== false) {
          await conversionEventRepository.recordTerminal(
            toMetaCapiHistoryRow(
              event,
              {
                inboxId: s.messengerA.inboxId,
                contactId: s.contactA.contactId,
              },
              ended,
            ),
            client,
          )
        }
        return event
      }

      const existing = async (ids: string[]) =>
        (
          await db
            .select({ id: metaCapiEventModel.id })
            .from(metaCapiEventModel)
            .where(eq(metaCapiEventModel.workspaceId, s.workspaceId))
        )
          .map((row) => row.id)
          .filter((id) => ids.includes(id))

      test("deletes only terminal rows past their window whose history exists, and keeps the rest", async () => {
        const old = await metaRow({}, { endedDaysAgo: 20 })
        const recent = await metaRow({}, { endedDaysAgo: 3 })
        const noHistory = await metaRow(
          {},
          { endedDaysAgo: 20, withHistory: false },
        )
        const pending = await metaRow(
          { capiStatus: "pending", capiSentAt: null },
          { endedDaysAgo: 20, withHistory: false },
        )
        const inStoreWithinWindow = await metaRow(
          {
            actionSource: "physical_store",
            source: "offline",
            contactInboxId: null,
            userData: { em: ["a".repeat(64)] },
          },
          { endedDaysAgo: 30 },
        )
        const inStorePast = await metaRow(
          {
            actionSource: "physical_store",
            source: "offline",
            contactInboxId: null,
            userData: { em: ["a".repeat(64)] },
          },
          { endedDaysAgo: 70 },
        )
        const ids = [
          old,
          recent,
          noHistory,
          pending,
          inStoreWithinWindow,
          inStorePast,
        ].map((row) => row?.id ?? "")

        await pruneConversionWorkingTables(pruneNow)

        expect(await existing(ids)).toEqual(
          [recent, noHistory, pending, inStoreWithinWindow]
            .map((row) => row?.id ?? "")
            .sort(),
        )
      })

      test("a row older than the raw retention goes without history, as history never keeps it", async () => {
        const ancient = await metaRow(
          { occurredAt: new Date(pruneNow.getTime() - 500 * DAY_MS) },
          { endedDaysAgo: 400, withHistory: false },
        )

        await pruneConversionWorkingTables(pruneNow)

        expect(await existing([ancient?.id ?? ""])).toEqual([])
      })

      test.each([
        [
          "the parity is not confirmed",
          () => vi.stubEnv("CONVERSION_READER_PARITY", "verify"),
        ],
        [
          "the backfill is not done",
          async () => {
            await db.delete(conversionHistoryBackfillModel)
          },
        ],
      ])("deletes nothing when %s", async (_name, arrange) => {
        const old = await metaRow({}, { endedDaysAgo: 20 })
        await arrange()

        await pruneConversionWorkingTables(pruneNow)

        expect(await existing([old?.id ?? ""])).toEqual([old?.id])
      })

      test("a batch is bounded by its limit (in a transaction that is rolled back)", async () => {
        class Rollback extends Error {}
        await db
          .transaction(async (tx) => {
            const rows = await Promise.all(
              [1, 2, 3, 4, 5].map(() =>
                metaRow(
                  {},
                  {
                    endedDaysAgo: 0,
                    at: new Date("1990-01-01T00:00:00Z"),
                    withHistory: false,
                    client: tx,
                  },
                ),
              ),
            )
            const ids = rows.map((row) => row?.id ?? "")

            const deleted = await metaCapiEventRepository.pruneTerminal(
              {
                actionSources: ["business_messaging"],
                updatedBefore: new Date(pruneNow.getTime() - 8 * DAY_MS),
                retentionBefore: new Date(pruneNow.getTime() - 400 * DAY_MS),
                limit: 2,
              },
              tx,
            )

            expect(deleted).toBe(2)
            const left = await tx
              .select({ id: metaCapiEventModel.id })
              .from(metaCapiEventModel)
              .where(eq(metaCapiEventModel.workspaceId, s.workspaceId))
            expect(left.filter((row) => ids.includes(row.id))).toHaveLength(3)
            throw new Rollback()
          })
          .catch((error: unknown) => {
            if (!(error instanceof Rollback)) {
              throw error
            }
          })
      })

      test("two prune instances at once delete every row exactly once", async () => {
        const rows = await Promise.all(
          Array.from({ length: 8 }, () => metaRow({}, { endedDaysAgo: 20 })),
        )
        const ids = rows.map((row) => row?.id ?? "")
        const input = {
          actionSources: ["business_messaging"],
          updatedBefore: new Date(pruneNow.getTime() - 8 * DAY_MS),
          retentionBefore: new Date(pruneNow.getTime() - 400 * DAY_MS),
          limit: 4,
        }

        const counts = await Promise.all([
          metaCapiEventRepository.pruneTerminal(input),
          metaCapiEventRepository.pruneTerminal(input),
          metaCapiEventRepository.pruneTerminal(input),
        ])
        await metaCapiEventRepository.pruneTerminal(input)

        // Every instance took its own rows (a row deleted twice could not be counted twice).
        expect(counts.every((count) => count <= 4)).toBe(true)
        expect(await existing(ids)).toEqual([])
      })

      test("the Auto send rows follow the same rules and gates", async () => {
        const old = await addAdsEvent(s, s.messengerA, s.contactA, {
          occurredAt: new Date(pruneNow.getTime() - 20 * DAY_MS),
          updatedAt: new Date(pruneNow.getTime() - 20 * DAY_MS),
        })
        const noHistory = await db
          .insert(adsConversionEventModel)
          .values({
            workspaceId: s.workspaceId,
            channel: "messenger",
            integrationMessengerId: s.messengerA.integrationId,
            source: "rule",
            eventType: "lead",
            sourceEventId: `src-${unique()}`,
            capiStatus: "sent",
            occurredAt: new Date(pruneNow.getTime() - 20 * DAY_MS),
            updatedAt: new Date(pruneNow.getTime() - 20 * DAY_MS),
          })
          .returning({ id: adsConversionEventModel.id })
        const present = async () =>
          (
            await db
              .select({ id: adsConversionEventModel.id })
              .from(adsConversionEventModel)
              .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))
          ).map((row) => row.id)

        vi.stubEnv("CONVERSION_READER_PARITY", "verify")
        await pruneConversionWorkingTables(pruneNow)
        expect(await present()).toContain(old?.id)

        vi.stubEnv("CONVERSION_READER_PARITY", "confirmed")
        await pruneConversionWorkingTables(pruneNow)
        const after = await present()
        expect(after).not.toContain(old?.id)
        expect(after).toContain(noHistory[0]?.id)
      })

      test("a manual event is answered from history after its working row is pruned, a retry is refused, and the history stays", async () => {
        // Dated now (the lookup bounds `occurredAt` around the id's time); the
        // working row is removed the way the prune does it.
        const event = await metaRow(
          {},
          { endedDaysAgo: 0, at: new Date(Date.now() - 20 * DAY_MS) },
        )
        await db
          .delete(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, event?.id ?? ""))

        const found = await getManualEvent({
          workspaceId: s.workspaceId,
          id: event?.id ?? "",
        })
        expect(found).toMatchObject({
          event: { id: event?.id, eventName: "Purchase", status: "sent" },
          contactId: s.contactA.contactId,
        })
        await expect(
          retryMetaCapiEvent({
            workspaceId: s.workspaceId,
            id: event?.id ?? "",
          }),
        ).rejects.toMatchObject({ code: "notRetryable" })
        const [history] = await db
          .select({ id: conversionEventModel.id })
          .from(conversionEventModel)
          .where(eq(conversionEventModel.originId, event?.id ?? ""))
        expect(history).toBeDefined()
      })

      test("findByOrigin looks the row up inside the id's time bound: found at its time, not found for a time the id cannot have", async () => {
        const inBound = await metaRow(
          {},
          { endedDaysAgo: 0, at: new Date(Date.now() - 20 * DAY_MS) },
        )
        const outOfBound = await metaRow({}, { endedDaysAgo: 20 })
        const exists = async (id: string | undefined) =>
          Boolean(
            await conversionEventRepository.findByOrigin({
              workspaceId: s.workspaceId,
              originStore: "metaCapi",
              originId: id ?? "",
            }),
          )

        expect(await exists(inBound?.id)).toBe(true)
        // Dated 2000 with an id of today: outside [id time - 63 days, id time + 1 day].
        expect(await exists(outOfBound?.id)).toBe(false)
      })

      test("an event of another source stays unreadable after the prune", async () => {
        const flow = await metaRow(
          { source: "flowStep", contactInboxId: s.contactA.contactInboxId },
          { endedDaysAgo: 0, at: new Date(Date.now() - 20 * DAY_MS) },
        )
        await db
          .delete(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, flow?.id ?? ""))

        await expect(
          getManualEvent({ workspaceId: s.workspaceId, id: flow?.id ?? "" }),
        ).resolves.toBeNull()
      })
    })

    describe("contact filters and segments on the per-contact summary", () => {
      let s: Seed
      const setBackfillDone = async (done: boolean) => {
        resetHistoryReadiness()
        await db.delete(conversionHistoryBackfillModel)
        await db.insert(conversionHistoryBackfillModel).values({
          store: "adsConversion",
          doneAt: done ? new Date() : null,
        })
      }

      beforeAll(async () => {
        s = await seed()
        await setBackfillDone(true)
      })

      /** An Auto send event through the repository (the row and its summary row), `daysAgo` before now. */
      const convert = async (
        contact: Seed["contactA"],
        over: Partial<typeof adsConversionEventModel.$inferInsert> & {
          daysAgo: number
        },
      ) => {
        const { daysAgo, ...rest } = over
        return await adsConversionEventRepository.insertIgnoreDuplicate({
          workspaceId: s.workspaceId,
          channel: "messenger",
          integrationMessengerId: s.messengerA.integrationId,
          source: "rule",
          eventType: "lead",
          adId: "ad-1",
          contactInboxId: contact.contactInboxId,
          sourceEventId: `src-${unique()}`,
          capiStatus: "sent",
          occurredAt: new Date(Date.now() - daysAgo * DAY_MS),
          ...rest,
        })
      }

      const freshContact = async (name: string) =>
        await newContact(s.workspaceId, s.messengerA, name)

      const matching = async (raw: ReturnType<typeof sql>) =>
        (
          await db.execute<{ id: string }>(sql`
            SELECT "Contact"."id"::text AS "id" FROM "Contact"
            WHERE "Contact"."workspaceId" = ${s.workspaceId}::bigint
              AND ${raw}
          `)
        ).rows.map((row) => row.id)

      /** The `ctwaConversion` filter, rendered the way the contact queries use it. */
      const conversionFilter = (operator: string, value?: string[]) =>
        matching(
          sql`${relationsFilterToSQL(
            contactModel,
            applyContactFilter(
              {
                operator: "and",
                conditions: [{ field: "ctwaConversion", operator, value }],
              } as never,
              s.workspaceId,
            ) as never,
          )}`,
        )

      const segment = (
        input: Partial<Parameters<typeof buildCtwaSegmentContactExists>[0]>,
      ) =>
        matching(
          sql`EXISTS (${buildCtwaSegmentContactExists(
            {
              segment: "leads",
              since: new Date("2000-01-01T00:00:00Z"),
              until: new Date("2100-01-01T00:00:00Z"),
              workspaceId: s.workspaceId,
              ...input,
            },
            contactModel.id,
            contactModel.workspaceId,
          )})`,
        )

      test("a conversion 10 days old is found after its working row is pruned", async () => {
        const contact = await freshContact("ten")
        const event = await convert(contact, { daysAgo: 10 })
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.id, event?.id ?? ""))

        expect(await conversionFilter("in", ["lead"])).toContain(
          contact.contactId,
        )
        expect(await segment({})).toContain(contact.contactId)
      })

      test("a conversion 14 months old (past the raw retention) is still found: the summary is lifetime", async () => {
        const contact = await freshContact("old")
        const event = await convert(contact, { daysAgo: 14 * 31 })
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.id, event?.id ?? ""))

        expect(await conversionFilter("in", ["lead"])).toContain(
          contact.contactId,
        )
      })

      test("a conversion that is still pending is found, as every status was", async () => {
        const contact = await freshContact("pending")
        await convert(contact, { daysAgo: 0, capiStatus: "pending" })

        expect(await conversionFilter("in", ["lead"])).toContain(
          contact.contactId,
        )
      })

      test("each event type, ad, channel, integration and UTC-day range narrows the segment exactly", async () => {
        const contact = await freshContact("seg")
        await convert(contact, {
          daysAgo: 0,
          occurredAt: new Date("2026-03-10T23:59:59Z"),
          adId: "ad-seg",
          eventType: "purchase",
        })
        const found = (input: Parameters<typeof segment>[0]) =>
          segment({ segment: "purchases", adId: "ad-seg", ...input }).then(
            (ids) => ids.includes(contact.contactId),
          )

        // The UTC day key is inclusive on both ends.
        expect(
          await found({
            since: new Date("2026-03-10T00:00:00Z"),
            until: new Date("2026-03-10T23:59:59.999Z"),
          }),
        ).toBe(true)
        expect(
          await found({
            since: new Date("2026-03-11T00:00:00Z"),
            until: new Date("2026-03-11T23:59:59.999Z"),
          }),
        ).toBe(false)
        expect(await found({ adId: "ad-other" })).toBe(false)
        expect(await found({ segment: "leads" })).toBe(false)
        expect(await found({ channel: "messenger" })).toBe(true)
        expect(await found({ channel: "instagram" })).toBe(false)
        expect(
          await found({ integrationMessengerId: s.messengerA.integrationId }),
        ).toBe(true)
        expect(
          await found({ integrationMessengerId: s.messengerB.integrationId }),
        ).toBe(false)
      })

      test("isEmpty and notIn find the contacts without a conversion", async () => {
        const without = await freshContact("none")
        const withLead = await freshContact("lead")
        await convert(withLead, { daysAgo: 1 })

        const empty = await conversionFilter("isEmpty")
        const notLead = await conversionFilter("notIn", ["lead"])

        expect(empty).toContain(without.contactId)
        expect(empty).not.toContain(withLead.contactId)
        expect(notLead).toContain(without.contactId)
        expect(notLead).not.toContain(withLead.contactId)
      })

      test("before the history backfill is done the filter reads the working table, and finds a row that has no summary row", async () => {
        await setBackfillDone(false)
        try {
          const contact = await freshContact("legacy")
          await addAdsEvent(s, s.messengerA, contact, {
            occurredAt: new Date(),
          })
          const summaryOnly = await freshContact("summary")
          const event = await convert(summaryOnly, { daysAgo: 1 })
          await db
            .delete(adsConversionEventModel)
            .where(eq(adsConversionEventModel.id, event?.id ?? ""))

          const ids = await conversionFilter("in", ["lead"])

          expect(ids).toContain(contact.contactId)
          expect(ids).not.toContain(summaryOnly.contactId)
        } finally {
          await setBackfillDone(true)
        }
      })

      test("the summary and the working table give the same contacts on one fixture", async () => {
        const contacts = [
          await freshContact("p1"),
          await freshContact("p2"),
          await freshContact("p3"),
        ]
        await convert(contacts[0] as Seed["contactA"], { daysAgo: 2 })
        await convert(contacts[1] as Seed["contactA"], {
          daysAgo: 3,
          eventType: "purchase",
          adId: null,
        })
        await convert(contacts[2] as Seed["contactA"], {
          daysAgo: 4,
          eventType: "purchase",
          capiStatus: "failed",
        })
        const read = async () => ({
          any: (await conversionFilter("in", ["lead", "purchase"])).sort(),
          purchases: (await segment({ segment: "purchases" })).sort(),
          ad: (await segment({ adId: "ad-1" })).sort(),
        })

        const ours = new Set(contacts.map((contact) => contact.contactId))
        const onlyOurs = (result: Awaited<ReturnType<typeof read>>) => ({
          any: result.any.filter((id) => ours.has(id)),
          purchases: result.purchases.filter((id) => ours.has(id)),
          ad: result.ad.filter((id) => ours.has(id)),
        })

        const fromSummary = onlyOurs(await read())
        await setBackfillDone(false)
        const fromWorkingTable = onlyOurs(
          await read().finally(() => setBackfillDone(true)),
        )

        expect(fromSummary).toEqual(fromWorkingTable)
        // p2's purchase names no ad on Messenger: organic in both reads.
        expect(fromSummary.any).toHaveLength(2)
        expect(fromSummary.purchases).toHaveLength(1)
      })

      test("the backfill covers every row of the working table, whatever its status and age, and is idempotent", async () => {
        const contact = await freshContact("backfill")
        const pending = await db
          .insert(adsConversionEventModel)
          .values({
            workspaceId: s.workspaceId,
            channel: "messenger",
            integrationMessengerId: s.messengerA.integrationId,
            source: "rule",
            eventType: "purchase",
            adId: "ad-old",
            contactInboxId: contact.contactInboxId,
            sourceEventId: `src-${unique()}`,
            capiStatus: "pending",
            occurredAt: new Date(Date.now() - 900 * DAY_MS),
          })
          .returning({ id: adsConversionEventModel.id })
        const ids = pending.map((row) => row.id)

        await contactConversionRepository.recordAdsEventsByIds(ids)
        await contactConversionRepository.recordAdsEventsByIds(ids)
        const last = await contactConversionRepository.recordAdsEventsFromId({
          fromId: minIdAtOrAfter(new Date(Date.now() - DAY_MS)),
          afterId: null,
          upToId: minIdAtOrAfter(new Date(Date.now() + DAY_MS)),
          limit: 10_000,
        })

        const rows = await db
          .select()
          .from(contactConversionModel)
          .where(eq(contactConversionModel.contactId, contact.contactId))
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ eventType: "purchase", adId: "ad-old" })
        expect(last).not.toBeUndefined()
      })

      test.each([
        ["in", [], false],
        ["notIn", [], true],
      ])("an empty %s list renders valid SQL on both branches and means none/all", async (operator, values, matchesAll) => {
        const contact = await freshContact("empty")
        await convert(contact, { daysAgo: 1 })

        for (const done of [true, false]) {
          await setBackfillDone(done)
          const ids = await conversionFilter(operator, values).finally(() =>
            setBackfillDone(true),
          )
          expect(ids.includes(contact.contactId)).toBe(matchesAll)
        }
      })

      test("a retarget audience equals the ctwaRetarget filter, with no age limit and across pages", async () => {
        const recent = await freshContact("aud-recent")
        const ancient = await freshContact("aud-ancient")
        const other = await freshContact("aud-other")
        await convert(recent, { daysAgo: 5, adId: "ad-aud" })
        await convert(ancient, { daysAgo: 900, adId: "ad-aud" })
        await convert(other, { daysAgo: 5, adId: "ad-else" })
        const input = {
          workspaceId: s.workspaceId,
          segment: "leads" as const,
          adId: "ad-aud",
          since: new Date("2000-01-01T00:00:00Z"),
          until: new Date("2100-01-01T00:00:00Z"),
        }
        const audience: string[] = []
        let afterId: string | undefined
        const source = await resolveRetargetSource()
        for (let page = 0; page < 10; page++) {
          const result = await listRetargetContacts({
            ...input,
            afterId,
            limit: 1,
            source,
          })
          audience.push(...result.rows.map((row) => row.contactId))
          afterId = result.rows.at(-1)?.id
          if (!(result.hasMore && afterId)) {
            break
          }
        }

        const filtered = await segment({ adId: "ad-aud" })

        expect(audience.sort()).toEqual(filtered.sort())
        expect(audience).toEqual(
          expect.arrayContaining([recent.contactId, ancient.contactId]),
        )
        expect(audience).not.toContain(other.contactId)
      })

      test("an audience read before the backfill is done comes from the working table and never throws on an old range", async () => {
        await setBackfillDone(false)
        try {
          const contact = await freshContact("aud-legacy")
          await addAdsEvent(s, s.messengerA, contact, {
            occurredAt: new Date("2026-08-02T00:00:00Z"),
            adId: "ad-legacy",
          })

          const result = await listRetargetContacts({
            workspaceId: s.workspaceId,
            segment: "leads",
            adId: "ad-legacy",
            since: new Date("2000-01-01T00:00:00Z"),
            until: new Date("2100-01-01T00:00:00Z"),
            limit: 10,
            source: await resolveRetargetSource(),
          })

          expect(result.rows.map((row) => row.contactId)).toContain(
            contact.contactId,
          )
        } finally {
          await setBackfillDone(true)
        }
      })

      test("deleting the contact or the workspace removes its summary rows", async () => {
        const contact = await freshContact("cascade")
        await convert(contact, { daysAgo: 1 })
        const rowsOf = () =>
          db
            .select()
            .from(contactConversionModel)
            .where(eq(contactConversionModel.contactId, contact.contactId))
        expect(await rowsOf()).toHaveLength(1)

        await db
          .delete(contactModel)
          .where(eq(contactModel.id, contact.contactId))

        expect(await rowsOf()).toHaveLength(0)
      })

      test("GET /v1/ads/conversions/{id} is answered from history after the working row is pruned, with the click id gone and the rest kept", async () => {
        const event = await addAdsEvent(s, s.messengerA, s.contactA, {
          occurredAt: new Date(Date.now() - 20 * DAY_MS),
          eventType: "purchase",
          value: "12.5",
          currency: "USD",
          ctwaClid: "click-1",
          wabaId: "waba-1",
          sourceEventId: "src-keep",
        })
        const live = await findWorkspaceEventOrFail({
          workspaceId: s.workspaceId,
          id: event?.id ?? "",
        })
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.id, event?.id ?? ""))

        const archived = await findWorkspaceEventOrFail({
          workspaceId: s.workspaceId,
          id: event?.id ?? "",
        })

        expect(live.ctwaClid).toBe("click-1")
        expect(archived).toMatchObject({
          id: live.id,
          channel: "messenger",
          integrationMessengerId: s.messengerA.integrationId,
          integrationWhatsappId: null,
          wabaId: "waba-1",
          sourceEventId: "src-keep",
          eventType: "purchase",
          value: "12.5",
          currency: "USD",
          capiStatus: "sent",
          adId: "ad-1",
          ctwaClid: null,
        })
        expect(archived.createdAt).toEqual(live.createdAt)
        expect(archived.occurredAt).toEqual(live.occurredAt)
      })

      test("a history row without its sourceEventId is a mapping failure: 404, not a made-up value", async () => {
        const event = await addAdsEvent(s, s.messengerA, s.contactA, {
          occurredAt: new Date(Date.now() - 15 * DAY_MS),
        })
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.id, event?.id ?? ""))
        await db
          .update(conversionEventModel)
          .set({ sourceEventId: null })
          .where(eq(conversionEventModel.originId, event?.id ?? ""))

        await expect(
          findWorkspaceEventOrFail({
            workspaceId: s.workspaceId,
            id: event?.id ?? "",
          }),
        ).rejects.toMatchObject({ httpStatusCode: 404 })
      })

      test("an unknown event id is a 404", async () => {
        await expect(
          findWorkspaceEventOrFail({
            workspaceId: s.workspaceId,
            id: "1",
          }),
        ).rejects.toMatchObject({ httpStatusCode: 404 })
      })
    })
  },
)
