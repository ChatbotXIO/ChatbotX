// @vitest-environment node

/**
 * The conversion-events import against a real database: matching, idempotent
 * re-runs, the lifecycle (claim, cancel, terminal states, recovery), the
 * workspace cap under concurrency and the disconnect race. Committed fixtures,
 * parallel calls on the shared pool, cleaned up in `afterAll` (workspace deletion
 * cascades).
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied; run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { and, db, eq, inArray, sql } from "@chatbotx.io/database/client"
import { importRepository } from "@chatbotx.io/database/repositories"
import {
  fileModel,
  importModel,
  integrationMessengerModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  realDatabaseUrl,
  seedContactChat,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

const enqueueSendBulk = vi.hoisted(() => vi.fn())
const queueAdd = vi.hoisted(() => vi.fn())
const queueGetJob = vi.hoisted(() => vi.fn())
const sendQueueHasRoom = vi.hoisted(() => vi.fn())
const frozenWorkspaces = vi.hoisted(() => new Set<string>())
vi.mock("../../src/meta-conversions/send-queue", async (importOriginal) => ({
  isLiveJobState: (
    await importOriginal<
      typeof import("../../src/meta-conversions/send-queue")
    >()
  ).isLiveJobState,
  enqueueSend: vi.fn(),
  enqueueSendBulk,
  isSendJobLive: vi.fn(),
  sendQueueHasRoom,
}))
vi.mock(
  "../../src/workspace-lifecycle/with-blocked-owner-guard",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../src/workspace-lifecycle/with-blocked-owner-guard")
    >()),
    resolveWorkspaceFreezeReasonById: (workspaceId: string) =>
      Promise.resolve({
        freezeReason: frozenWorkspaces.has(workspaceId) ? "blocked" : null,
      }),
  }),
)
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  defaultQueue: { add: queueAdd, getJob: queueGetJob },
}))

const {
  ConversionImportCongestedError,
  prepareConversionEventImport,
  processConversionEventImportBatch,
} = await import("../../src/meta-conversions/conversion-event-import")
const { ConversionImportRunLostError } = await import(
  "../../src/meta-conversions/bulk-store"
)
type ImportRow =
  import("../../src/meta-conversions/conversion-event-import").ConversionEventImportRow
const { CONVERSION_EVENT_IMPORT_CONTINUATION_DELAY_MS, importService } =
  await import("../../src/import/service")
const { MAX_ACTIVE_CONVERSION_EVENT_IMPORTS } = await import(
  "@chatbotx.io/database/partials"
)
const { conversionEventRepository, metaCapiDestinationRepository } =
  await import("@chatbotx.io/database/repositories")
const { toMetaCapiHistoryRow } = await import(
  "../../src/conversions/history-row"
)

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const databaseUrl = realDatabaseUrl()
const DAY = 24 * 60 * 60 * 1000

/**
 * Ends a run the test took over: a `processing` import keeps the destination's single
 * slot (a cancel is only a request until its run ends it), so the next import of the
 * test needs the first one finished.
 */
const finishRun = (importId: string) =>
  importRepository.finalizeProcessing({
    importId,
    claimToken: tokenOf(importId),
    status: "completed",
    counters: { processed: 0, success: 0, failed: 0 },
    errorSample: [],
    errorMessage: null,
    resultSummary: {},
  })

/** The claim token each import was last claimed under, so a test can write as that run. */
const claimTokens = new Map<string, string>()
const tokenOf = (importId: string): string =>
  claimTokens.get(importId) ?? "never-claimed"
const claimRun = async (
  importId: string,
  staleBefore: Date = new Date(0),
): Promise<boolean> => {
  const claimToken = crypto.randomUUID()
  const claimed = await importRepository.claimConversionEventsRun({
    importId,
    staleAfterMs: Date.now() - staleBefore.getTime(),
    claimToken,
  })
  if (claimed) {
    claimTokens.set(importId, claimToken)
  }
  return claimed
}
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)
const CSV_MIME = "text/csv"

type Destination = {
  inboxId: string
  integrationId: string
  /** The Page the integration belongs to: the part of an event key that survives a reconnect. */
  metaResourceId: string
  key: string
}

describe.skipIf(!databaseUrl)("conversion events import (database)", () => {
  let workspaceId: string
  let otherWorkspaceId: string
  let ownerId: string
  const userIds: string[] = []
  let a: Destination
  let psidContactInboxId: string
  let emailContactInboxId: string
  let phoneContactInboxId: string

  const seedUser = async (label: string): Promise<string> => {
    const userId = await seedOwner(
      db,
      `import-db-${label}-${Date.now()}-${Math.random()}@example.test`,
    )
    userIds.push(userId)
    return userId
  }

  const seedImportWorkspace = (name: string, timezone = "UTC") =>
    seedWorkspace(db, { name, ownerId, timezone, targetCountry: "VN" })

  const seedDestination = async (
    label: string,
    inWorkspaceId = workspaceId,
  ): Promise<Destination> => {
    const inboxId = await seedInbox(db, {
      name: `import-db-${label}`,
      channel: "messenger",
      sourceId: `import-db-${label}-${Math.random()}`,
      workspaceId: inWorkspaceId,
    })
    const pageId = `page-${label}-${Math.random()}`
    const integrationId = await seedMessengerIntegration(db, {
      pageId,
      name: label,
      workspaceId: inWorkspaceId,
      inboxId,
      datasetId: `ds-${label}`,
      hasCapiScope: true,
    })
    return {
      inboxId,
      integrationId,
      metaResourceId: pageId,
      key: `meta:messenger:${inboxId}`,
    }
  }

  const seedChat = async (
    destination: Destination,
    contact: { email?: string; phoneNumber?: string },
    psid: string,
  ): Promise<string> =>
    (
      await seedContactChat(db, {
        workspaceId,
        inboxId: destination.inboxId,
        sourceId: psid,
        contact: { firstName: "Cust", ...contact },
      })
    ).contactInboxId

  const seedFile = async (
    over: Partial<typeof fileModel.$inferInsert> = {},
  ): Promise<string> => {
    const [file] = await db
      .insert(fileModel)
      .values({
        workspaceId,
        contextType: "import",
        subType: "conversionEvents",
        path: `import-db/${Math.random()}.csv`,
        fileName: "sales.csv",
        mimeType: CSV_MIME,
        ...over,
      })
      .returning({ id: fileModel.id })
    return file?.id ?? ""
  }

  const meta = {
    columnMap: {
      eventTime: "time",
      eventName: "event",
      email: "email",
    },
    allowDuplicates: false,
    dryRun: false,
  }

  const start = async (
    destination: Destination,
    over: Partial<
      Parameters<typeof importService.startConversionEventImport>[0]
    > = {},
  ) =>
    importService.startConversionEventImport({
      workspaceId,
      userId: ownerId,
      fileId: await seedFile(),
      destinationKey: destination.key,
      meta,
      ...over,
    })

  /** Makes the import `processing` under a fresh claim, as a worker taking it over would. */
  const takeOver = async (importId: string): Promise<string> => {
    const claimToken = crypto.randomUUID()
    await db
      .update(importModel)
      .set({ status: "processing", claimToken })
      .where(eq(importModel.id, importId))
    claimTokens.set(importId, claimToken)
    return claimToken
  }

  const context = async (
    importId: string,
    settings: { allowDuplicates?: boolean; dryRun?: boolean } = {},
    destination = a,
  ) => {
    const prepared = await prepareConversionEventImport({
      importId,
      // A preview stores nothing, so it holds no claim; any other run owns the import.
      claimToken: settings.dryRun ? "dry-run" : await takeOver(importId),
      workspaceId,
      userId: ownerId,
      inboxId: destination.inboxId,
      settings: { allowDuplicates: false, dryRun: false, ...settings },
    })
    if (!prepared.ok) {
      throw new Error(prepared.reason)
    }
    return prepared.context
  }

  const row = (
    over: Partial<ImportRow> & { rowNumber: number },
  ): ImportRow => ({
    eventId: `evt-${Math.random()}`,
    eventName: "purchase",
    occurredAt: daysAgo(1),
    email: "nobody@example.com",
    value: "10.50",
    currency: "USD",
    ...over,
  })

  const eventsOf = (integrationId: string) =>
    db
      .select()
      .from(metaCapiEventModel)
      .where(eq(metaCapiEventModel.integrationId, integrationId))

  const reasons = (
    outcomes: Awaited<ReturnType<typeof processConversionEventImportBatch>>,
  ) => outcomes.map((outcome) => outcome.reason)

  beforeAll(async () => {
    ownerId = await seedUser("owner")
    workspaceId = await seedImportWorkspace("import-db")
    otherWorkspaceId = await seedImportWorkspace("import-db-other")
    a = await seedDestination("a")
    psidContactInboxId = await seedChat(a, {}, "psid-1")
    emailContactInboxId = await seedChat(
      a,
      { email: "ana@example.com" },
      "psid-2",
    )
    phoneContactInboxId = await seedChat(
      a,
      { phoneNumber: "+84901234567" },
      "psid-3",
    )
  })

  beforeEach(async () => {
    // Each test starts with free import slots: the workspace cap would otherwise
    // be eaten by the imports earlier tests left active.
    await db
      .update(importModel)
      .set({ status: "completed" })
      .where(
        and(
          eq(importModel.workspaceId, workspaceId),
          inArray(importModel.status, ["pending", "processing"]),
        ),
      )
    enqueueSendBulk.mockReset()
    enqueueSendBulk.mockResolvedValue(undefined)
    sendQueueHasRoom.mockReset()
    sendQueueHasRoom.mockResolvedValue(true)
    frozenWorkspaces.clear()
    queueAdd.mockReset()
    queueAdd.mockResolvedValue(undefined)
    queueGetJob.mockReset()
    queueGetJob.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db
      .delete(workspaceModel)
      .where(eq(workspaceModel.id, otherWorkspaceId))
    for (const id of userIds) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  describe("matching and categorizing rows", () => {
    test("a PSID, an email and a phone each match a chat; others are offline, unidentified, expired, invalid", async () => {
      const { importId } = await start(a)
      const ctx = await context(importId)

      const outcomes = await processConversionEventImportBatch(ctx, [
        row({
          rowNumber: 2,
          psid: "psid-1",
          email: undefined,
          eventId: "m-psid",
        }),
        row({ rowNumber: 3, email: "Ana@Example.com", eventId: "m-email" }),
        row({
          rowNumber: 4,
          email: undefined,
          phone: "0901234567",
          eventId: "m-phone",
        }),
        row({
          rowNumber: 5,
          email: "walkin@example.com",
          eventId: "m-offline",
        }),
        row({
          rowNumber: 6,
          psid: "unknown",
          email: undefined,
          eventId: "m-none",
        }),
        row({
          rowNumber: 7,
          email: "walkin2@example.com",
          occurredAt: daysAgo(70),
          eventId: "m-old-offline",
        }),
        row({
          rowNumber: 8,
          email: "ana@example.com",
          occurredAt: daysAgo(10),
          eventId: "m-old-chat",
        }),
        row({
          rowNumber: 14,
          psid: "psid-1",
          email: undefined,
          occurredAt: daysAgo(10),
          eventId: "m-old-psid",
        }),
        row({
          rowNumber: 9,
          psid: "psid-1",
          email: undefined,
          eventName: "Bogus",
          eventId: "m-bad-name",
        }),
        row({
          rowNumber: 10,
          email: "walkin4@example.com",
          value: undefined,
          eventId: "m-no-value",
        }),
        row({
          rowNumber: 11,
          email: "walkin5@example.com",
          currency: "ZZZ",
          eventId: "m-bad-currency",
        }),
        row({ rowNumber: 12, email: "not-an-email", eventId: "m-bad-email" }),
        row({
          rowNumber: 13,
          email: "walkin6@example.com",
          eventId: undefined,
          orderId: undefined,
        }),
      ])

      expect(reasons(outcomes)).toEqual([
        "matched",
        "matched",
        "matched",
        "offline",
        "identityNotFound",
        "expired",
        // Past the chat window but with an email: an in-store sale (D2).
        "offline",
        "expired",
        "invalid",
        "invalid",
        "invalid",
        "invalid",
        "invalid",
      ])
      const stored = await db
        .select()
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.importId, importId))
      const byKey = new Map(stored.map((event) => [event.sourceKey, event]))
      expect(stored).toHaveLength(5)
      expect(byKey.get(`ext:${a.metaResourceId}:m-psid`)).toMatchObject({
        source: "import",
        contactInboxId: psidContactInboxId,
        actionSource: "business_messaging",
      })
      expect(byKey.get(`ext:${a.metaResourceId}:m-email`)).toMatchObject({
        source: "import",
        contactInboxId: emailContactInboxId,
      })
      expect(byKey.get(`ext:${a.metaResourceId}:m-phone`)).toMatchObject({
        source: "import",
        contactInboxId: phoneContactInboxId,
      })
      expect(byKey.get(`ext:${a.metaResourceId}:m-offline`)).toMatchObject({
        source: "offline",
        contactInboxId: null,
        actionSource: "physical_store",
        importId,
      })
      // Hashed identity only, never the plain email.
      expect(JSON.stringify(stored)).not.toContain("walkin@example.com")
      // Every stored row is queued once, in one bulk call.
      expect(enqueueSendBulk).toHaveBeenCalledTimes(1)
      expect(enqueueSendBulk.mock.calls[0]?.[0]).toHaveLength(5)
    })

    test("send jobs are queued at most 100 per call", async () => {
      const { importId } = await start(a)
      const ctx = await context(importId)
      const rows = Array.from({ length: 250 }, (_, index) =>
        row({
          rowNumber: index + 2,
          email: `bulk${index}@example.com`,
          eventId: `bulk-${index}`,
        }),
      )

      const outcomes = await processConversionEventImportBatch(ctx, rows)

      expect(outcomes.every((outcome) => outcome.reason === "offline")).toBe(
        true,
      )
      expect(
        enqueueSendBulk.mock.calls.map(([events]) => events.length),
      ).toEqual([100, 100, 50])
    })
  })

  describe("import row", () => {
    test("each stored event keeps its row of the file, and the history copy carries it", async () => {
      const { importId } = await start(a)
      const ctx = await context(importId)

      await processConversionEventImportBatch(ctx, [
        row({ rowNumber: 2, psid: "psid-1", email: undefined, eventId: "r-2" }),
        row({ rowNumber: 17, email: "walkin@example.com", eventId: "r-17" }),
      ])

      const stored = await db
        .select()
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.importId, importId))
      const rowOf = (key: string) =>
        stored.find((event) => event.sourceKey.endsWith(key))
      expect(rowOf("r-2")?.importRow).toBe(2)
      expect(rowOf("r-17")?.importRow).toBe(17)

      const offline = rowOf("r-17")
      if (!offline) {
        throw new Error("the offline event was not stored")
      }
      await conversionEventRepository.recordTerminal(
        toMetaCapiHistoryRow(
          offline,
          { inboxId: a.inboxId, contactId: null },
          new Date(),
        ),
      )
      const history = await conversionEventRepository.findByOrigin({
        workspaceId,
        originStore: "metaCapi",
        originId: offline.id,
      })
      expect(history).toMatchObject({ importId, importRow: 17 })
    })
  })

  describe("idempotency", () => {
    test("a file in another order stores the same events; the second import counts them duplicates", async () => {
      const first = await start(a)
      const rows = [
        row({ rowNumber: 2, email: "o1@example.com", eventId: "ord-1" }),
        row({ rowNumber: 3, email: "o2@example.com", eventId: "ord-2" }),
      ]
      expect(
        reasons(
          await processConversionEventImportBatch(
            await context(first.importId),
            rows,
          ),
        ),
      ).toEqual(["offline", "offline"])

      // Cancel the first so the destination's single slot is free for the second.
      await finishRun(first.importId)
      const second = await start(a)
      const reordered = [...rows]
        .reverse()
        .map((r, index) => ({ ...r, rowNumber: index + 2 }))
      expect(
        reasons(
          await processConversionEventImportBatch(
            await context(second.importId),
            reordered,
          ),
        ),
      ).toEqual(["duplicate", "duplicate"])
      expect(
        (await eventsOf(a.integrationId)).filter((e) =>
          e.sourceKey.endsWith(":ord-1"),
        ),
      ).toHaveLength(1)
    })

    test("a corrected re-upload: unchanged rows are duplicates, a changed one conflicts, a new one is stored", async () => {
      const first = await start(a)
      await processConversionEventImportBatch(await context(first.importId), [
        row({
          rowNumber: 2,
          email: "c1@example.com",
          eventId: "fix-1",
          value: "10",
        }),
        row({
          rowNumber: 3,
          email: "c2@example.com",
          eventId: "fix-2",
          value: "20",
        }),
      ])
      await finishRun(first.importId)

      const second = await start(a)
      const outcomes = await processConversionEventImportBatch(
        await context(second.importId),
        [
          row({
            rowNumber: 2,
            email: "c1@example.com",
            eventId: "fix-1",
            value: "10",
          }),
          row({
            rowNumber: 3,
            email: "c2@example.com",
            eventId: "fix-2",
            value: "25",
          }),
          row({
            rowNumber: 4,
            email: "c3@example.com",
            eventId: "fix-3",
            value: "30",
          }),
        ],
      )

      expect(reasons(outcomes)).toEqual(["duplicate", "duplicate", "offline"])
      expect(outcomes[1]?.error?.code).toBe("idempotencyConflict")
    })

    test("the same event twice in one file is stored once; the repeat is a duplicate", async () => {
      const { importId } = await start(a)
      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [
          row({ rowNumber: 2, email: "d@example.com", eventId: "same-file" }),
          row({ rowNumber: 3, email: "d@example.com", eventId: "same-file" }),
        ],
      )

      expect(reasons(outcomes)).toEqual(["offline", "duplicate"])
    })

    test("an order id (no event id) gives a stable key: the same order, event and time collide", async () => {
      const { importId } = await start(a)
      const at = daysAgo(2)
      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [
          row({
            rowNumber: 2,
            email: "e@example.com",
            eventId: undefined,
            orderId: "SO-1",
            occurredAt: at,
          }),
          row({
            rowNumber: 3,
            email: "e@example.com",
            eventId: undefined,
            orderId: "SO-1",
            occurredAt: at,
          }),
          row({
            rowNumber: 4,
            email: "e@example.com",
            eventId: undefined,
            orderId: "SO-1",
            occurredAt: daysAgo(3),
          }),
        ],
      )

      expect(reasons(outcomes)).toEqual(["offline", "duplicate", "offline"])
    })

    test("a restart re-reads the file: rows the first run stored count as successes, nothing new is stored", async () => {
      const { importId } = await start(a)
      const rows = [
        row({ rowNumber: 2, email: "r1@example.com", eventId: "restart-1" }),
        row({
          rowNumber: 3,
          psid: "psid-1",
          email: undefined,
          eventId: "restart-2",
        }),
      ]
      const firstRun = await processConversionEventImportBatch(
        await context(importId),
        rows,
      )
      const stored = (await eventsOf(a.integrationId)).filter((e) =>
        e.sourceKey.includes(":restart-"),
      )
      const jobIds = enqueueSendBulk.mock.calls.flatMap(([events]) =>
        events.map(
          (event: { id: string; attempt: number }) =>
            `${event.id}:${event.attempt}`,
        ),
      )
      enqueueSendBulk.mockClear()

      // A new run: a fresh context (an empty seen-keys set), the same file.
      const secondRun = await processConversionEventImportBatch(
        await context(importId),
        rows,
      )

      expect(reasons(secondRun)).toEqual(reasons(firstRun))
      expect(
        (await eventsOf(a.integrationId)).filter((e) =>
          e.sourceKey.includes(":restart-"),
        ),
      ).toHaveLength(stored.length)
      // A batch of pure replays writes nothing; rows still pending are queued
      // again under the same job ids, which the queue de-duplicates.
      const requeued = enqueueSendBulk.mock.calls.flatMap(([events]) =>
        events.map(
          (event: { id: string; attempt: number }) =>
            `${event.id}:${event.attempt}`,
        ),
      )
      expect(requeued.sort()).toEqual(jobIds.sort())
    })

    test("a crash after the commit but before the sends were queued: the restart queues them at once", async () => {
      const { importId } = await start(a)
      const rows = [
        row({ rowNumber: 2, email: "crash@example.com", eventId: "crash-1" }),
      ]
      // The first run commits the row, then fails to queue its send.
      enqueueSendBulk.mockRejectedValueOnce(new Error("redis down"))
      await processConversionEventImportBatch(await context(importId), rows)
      const [stored] = (await eventsOf(a.integrationId)).filter((e) =>
        e.sourceKey.endsWith(":crash-1"),
      )
      expect(stored?.capiStatus).toBe("pending")
      enqueueSendBulk.mockClear()

      const restart = await processConversionEventImportBatch(
        await context(importId),
        rows,
      )

      expect(reasons(restart)).toEqual(["offline"])
      expect(enqueueSendBulk).toHaveBeenCalledTimes(1)
      expect(enqueueSendBulk.mock.calls[0]?.[0]).toEqual([
        expect.objectContaining({ id: stored?.id }),
      ])
    })

    test("allow duplicates: another import stores the event again, a restart of the same import does not", async () => {
      const first = await start(a)
      const rows = [
        row({ rowNumber: 2, email: "dup@example.com", eventId: "allow-dup" }),
      ]
      const settings = { allowDuplicates: true }
      expect(
        reasons(
          await processConversionEventImportBatch(
            await context(first.importId, settings),
            rows,
          ),
        ),
      ).toEqual(["offline"])
      expect(
        reasons(
          await processConversionEventImportBatch(
            await context(first.importId, settings),
            rows,
          ),
        ),
      ).toEqual(["offline"])
      await finishRun(first.importId)

      const second = await start(a)
      expect(
        reasons(
          await processConversionEventImportBatch(
            await context(second.importId, settings),
            rows,
          ),
        ),
      ).toEqual(["offline"])

      const keys = (await eventsOf(a.integrationId)).map((e) => e.sourceKey)
      expect(
        keys.filter((key) => key.endsWith(`imp-${first.importId}-2`)),
      ).toHaveLength(1)
      expect(
        keys.filter((key) => key.endsWith(`imp-${second.importId}-2`)),
      ).toHaveLength(1)
    })

    test("a dry run reports the same reasons and persists nothing", async () => {
      const { importId } = await start(a, {
        meta: { ...meta, dryRun: true },
      })
      const before = (await eventsOf(a.integrationId)).length
      const outcomes = await processConversionEventImportBatch(
        await context(importId, { dryRun: true }),
        [
          row({ rowNumber: 2, email: "dry@example.com", eventId: "dry-1" }),
          row({
            rowNumber: 3,
            psid: "psid-1",
            email: undefined,
            eventId: "dry-2",
          }),
          row({ rowNumber: 4, email: "ana@example.com", eventId: "m-email" }),
          row({
            rowNumber: 5,
            psid: "psid-1",
            email: undefined,
            eventName: "Bogus",
          }),
        ],
      )

      expect(reasons(outcomes)).toEqual([
        "offline",
        "matched",
        "duplicate",
        "invalid",
      ])
      expect((await eventsOf(a.integrationId)).length).toBe(before)
      expect(enqueueSendBulk).not.toHaveBeenCalled()
      const [stored] = await db
        .select({ meta: importModel.meta })
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(JSON.stringify(stored?.meta)).not.toContain("testEventCode")
    })
  })

  describe("the disconnect race", () => {
    test("an insert that starts after a disconnect commits is refused, and nothing is stored", async () => {
      const b = await seedDestination("race")
      const { importId } = await start(b)
      const ctx = await context(importId, {}, b)

      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const disconnect = db.transaction(async (tx) => {
        await metaCapiDestinationRepository.lockExclusive(
          {
            channel: "messenger",
            workspaceId,
            integrationId: b.integrationId,
          },
          tx,
        )
        await tx
          .update(integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(integrationMessengerModel.id, b.integrationId))
        await held
      })
      // Give the disconnect the lock first, then start the batch behind it.
      await new Promise((resolve) => setTimeout(resolve, 100))
      const batch = processConversionEventImportBatch(ctx, [
        row({ rowNumber: 2, email: "race@example.com", eventId: "race-1" }),
      ])
      const settled = batch.then(
        () => "resolved",
        (error: Error) => error.message,
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      release()
      await disconnect

      expect(await settled).toContain("not connected")
      expect(await eventsOf(b.integrationId)).toHaveLength(0)
      await expect(
        prepareConversionEventImport({
          importId,
          claimToken: tokenOf(importId),
          workspaceId,
          userId: ownerId,
          inboxId: b.inboxId,
          settings: { allowDuplicates: false, dryRun: false },
        }),
      ).resolves.toMatchObject({ ok: false })
    })
  })

  describe("starting an import", () => {
    test("a file of another workspace is not found", async () => {
      const [foreign] = await db
        .insert(fileModel)
        .values({
          workspaceId: otherWorkspaceId,
          contextType: "import",
          subType: "conversionEvents",
          path: `import-db/foreign-${Math.random()}.csv`,
          fileName: "x.csv",
          mimeType: CSV_MIME,
        })
        .returning({ id: fileModel.id })

      await expect(
        start(a, { fileId: foreign?.id ?? "" }),
      ).rejects.toMatchObject({ code: "conversionImportFileNotFound" })
    })

    test("a file of another import type or MIME is refused", async () => {
      await expect(
        start(a, { fileId: await seedFile({ subType: "products" }) }),
      ).rejects.toMatchObject({ code: "conversionImportFileTypeInvalid" })
      await expect(
        start(a, { fileId: await seedFile({ mimeType: "image/png" }) }),
      ).rejects.toMatchObject({ code: "conversionImportFileTypeInvalid" })
    })

    test("a map with no customer column, or no event time, is refused", async () => {
      await expect(
        start(a, {
          meta: { ...meta, columnMap: { eventTime: "t", eventName: "e" } },
        }),
      ).rejects.toMatchObject({ code: "conversionImportColumnMapInvalid" })
      await expect(
        start(a, {
          meta: { ...meta, columnMap: { email: "e", eventName: "e" } },
        }),
      ).rejects.toMatchObject({ code: "conversionImportColumnMapInvalid" })
    })

    test("the destination comes from destinationKey inside the workspace, never from free text", async () => {
      const foreign = await seedDestination("foreign", otherWorkspaceId)

      await expect(
        start(a, { destinationKey: foreign.key }),
      ).rejects.toMatchObject({
        code: "destinationNotFound",
      })
      await expect(
        start(a, { destinationKey: "inbox-1" }),
      ).rejects.toMatchObject({
        code: "destinationNotFound",
      })
    })

    test("creates a pending import on the destination's inbox and queues one run", async () => {
      const c = await seedDestination("create")

      const { importId } = await start(c)

      const [created] = await db
        .select()
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(created).toMatchObject({
        type: "conversionEvents",
        status: "pending",
        inboxId: c.inboxId,
        resultSummary: {},
      })
      expect(queueAdd).toHaveBeenCalledTimes(1)
      expect(queueAdd.mock.calls[0]?.[1]).toMatchObject({
        data: { importId },
      })
    })

    test("two concurrent creates for one destination: one succeeds, one is 'already running'", async () => {
      const c = await seedDestination("concurrent")

      const results = await Promise.allSettled([start(c), start(c)])

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      const rejected = results.find((r) => r.status === "rejected")
      expect(rejected).toMatchObject({
        reason: { code: "conversionImportAlreadyRunning" },
      })
    })

    test("the workspace cap of active imports holds under concurrency", async () => {
      const capWorkspace = await seedImportWorkspace("import-db-cap")
      const destinations = await Promise.all(
        Array.from(
          { length: MAX_ACTIVE_CONVERSION_EVENT_IMPORTS + 2 },
          (_, i) => seedDestination(`cap-${i}`, capWorkspace),
        ),
      )
      const files = await Promise.all(
        destinations.map(async () => {
          const [file] = await db
            .insert(fileModel)
            .values({
              workspaceId: capWorkspace,
              contextType: "import",
              subType: "conversionEvents",
              path: `import-db/cap-${Math.random()}.csv`,
              fileName: "cap.csv",
              mimeType: CSV_MIME,
            })
            .returning({ id: fileModel.id })
          return file?.id ?? ""
        }),
      )

      const results = await Promise.allSettled(
        destinations.map((destination, index) =>
          importService.startConversionEventImport({
            workspaceId: capWorkspace,
            userId: ownerId,
            fileId: files[index] ?? "",
            destinationKey: destination.key,
            meta,
          }),
        ),
      )

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
        MAX_ACTIVE_CONVERSION_EVENT_IMPORTS,
      )
      expect(
        results.filter(
          (r) =>
            r.status === "rejected" &&
            (r.reason as { code?: string }).code ===
              "conversionImportLimitReached",
        ),
      ).toHaveLength(2)
      await db.delete(workspaceModel).where(eq(workspaceModel.id, capWorkspace))
    })

    test("the database refuses a conversion import without an inbox and a second live one for an inbox", async () => {
      const c = await seedDestination("checks")
      const fileId = await seedFile()
      const base = {
        workspaceId,
        fileId,
        type: "conversionEvents" as const,
        format: "csv" as const,
        status: "pending" as const,
        meta: { ...meta, timezone: "UTC" },
        resultSummary: {},
      }

      await expect(
        db.insert(importModel).values({ ...base, inboxId: null }),
      ).rejects.toThrow()
      await db.insert(importModel).values({ ...base, inboxId: c.inboxId })
      await expect(
        db.insert(importModel).values({ ...base, inboxId: c.inboxId }),
      ).rejects.toThrow()
      // A finished one frees the slot.
      await db
        .update(importModel)
        .set({ status: "completed" })
        .where(eq(importModel.inboxId, c.inboxId))
      await expect(
        db.insert(importModel).values({ ...base, inboxId: c.inboxId }),
      ).resolves.toBeDefined()
    })
  })

  describe("the run lifecycle", () => {
    const statusOf = async (importId: string) => {
      const [found] = await db
        .select({
          status: importModel.status,
          cancelRequestedAt: importModel.cancelRequestedAt,
        })
        .from(importModel)
        .where(eq(importModel.id, importId))
      return found
    }

    const finalization = (
      importId: string,
      status: "completed" | "cancelled" | "failed",
    ) => ({
      importId,
      claimToken: tokenOf(importId),
      status,
      counters: { processed: 3, success: 2, failed: 1 },
      errorSample: [],
      errorMessage: null,
      resultSummary: { countsByReason: { offline: 2, invalid: 1 } },
    })

    test("two workers claim one import: exactly one gets it", async () => {
      const c = await seedDestination("claim")
      const { importId } = await start(c)
      const staleBefore = new Date(Date.now() - 5 * 60 * 1000)

      const claims = await Promise.all([
        claimRun(importId, staleBefore),
        claimRun(importId, staleBefore),
      ])

      expect(claims.filter(Boolean)).toHaveLength(1)
      expect((await statusOf(importId))?.status).toBe("processing")
    })

    test("a processing import whose last write is stale can be claimed again; a fresh one cannot", async () => {
      const c = await seedDestination("stale")
      const { importId } = await start(c)
      await claimRun(importId, new Date(Date.now() - 5 * 60 * 1000))

      expect(
        await claimRun(importId, new Date(Date.now() - 5 * 60 * 1000)),
      ).toBe(false)
      expect(await claimRun(importId, new Date(Date.now() + 60 * 1000))).toBe(
        true,
      )
    })

    test("cancelling a pending import ends it at once and it can no longer be claimed", async () => {
      const c = await seedDestination("cancel-pending")
      const { importId } = await start(c)

      await expect(
        importService.requestCancel({ workspaceId, importId }),
      ).resolves.toEqual({
        status: "cancelled",
      })

      expect((await statusOf(importId))?.status).toBe("cancelled")
      expect(await claimRun(importId, new Date(Date.now() + 60 * 1000))).toBe(
        false,
      )
    })

    test("cancelling a processing import records the request; the run ends it between batches", async () => {
      const c = await seedDestination("cancel-processing")
      const { importId } = await start(c)
      await claimRun(importId, new Date(0))

      await expect(
        importService.requestCancel({ workspaceId, importId }),
      ).resolves.toEqual({
        status: "cancelling",
      })
      // Asking again changes nothing.
      await expect(
        importService.requestCancel({ workspaceId, importId }),
      ).resolves.toEqual({
        status: "cancelling",
      })

      expect(
        await importRepository.isRunStopRequested({
          importId,
          claimToken: tokenOf(importId),
        }),
      ).toBe(true)
      expect((await statusOf(importId))?.status).toBe("processing")
      expect(
        await importRepository.finalizeProcessing(
          finalization(importId, "cancelled"),
        ),
      ).toBe(true)
      expect((await statusOf(importId))?.status).toBe("cancelled")
    })

    test("cancelling a finished import, or one of another workspace, is refused", async () => {
      const c = await seedDestination("cancel-done")
      const { importId } = await start(c)
      await claimRun(importId, new Date(0))
      await importRepository.finalizeProcessing(
        finalization(importId, "completed"),
      )

      await expect(
        importService.requestCancel({ workspaceId, importId }),
      ).rejects.toMatchObject({
        code: "conversionImportNotCancellable",
      })
      await expect(
        importService.requestCancel({
          workspaceId: otherWorkspaceId,
          importId,
        }),
      ).rejects.toMatchObject({ code: "conversionImportNotFound" })
    })

    test("terminal states are immutable: a late finalize changes nothing", async () => {
      const c = await seedDestination("terminal")
      const { importId } = await start(c)
      await claimRun(importId, new Date(0))
      expect(
        await importRepository.finalizeProcessing(
          finalization(importId, "completed"),
        ),
      ).toBe(true)

      expect(
        await importRepository.finalizeProcessing(
          finalization(importId, "failed"),
        ),
      ).toBe(false)

      const [stored] = await db
        .select()
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(stored).toMatchObject({
        status: "completed",
        successCount: 2,
        failedCount: 1,
        resultSummary: { countsByReason: { offline: 2, invalid: 1 } },
      })
    })

    test("the recovery sweep re-queues stale pending and processing imports only", async () => {
      const stalePending = await start(await seedDestination("sweep-1"))
      const staleProcessing = await start(await seedDestination("sweep-2"))
      const fresh = await start(await seedDestination("sweep-3"))
      await claimRun(staleProcessing.importId, new Date(0))
      const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000)
      for (const id of [stalePending.importId, staleProcessing.importId]) {
        await db.execute(
          // A raw write on purpose: `updatedAt` would otherwise be refreshed.
          (await import("drizzle-orm"))
            .sql`UPDATE "Import" SET "updatedAt" = ${sixMinutesAgo} WHERE id = ${id}`,
        )
      }
      queueAdd.mockClear()

      await importService.recoverStalledConversionEventImports()

      const requeued = queueAdd.mock.calls.map(
        ([, job]) => (job as { data: { importId: string } }).data.importId,
      )
      expect(requeued).toContain(stalePending.importId)
      expect(requeued).toContain(staleProcessing.importId)
      expect(requeued).not.toContain(fresh.importId)
    })

    test("the recovery sweep skips an import whose recovery job is still live and removes a retained finished one", async () => {
      const live = await start(await seedDestination("sweep-live"))
      const finished = await start(await seedDestination("sweep-finished"))
      const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000)
      for (const id of [live.importId, finished.importId]) {
        await db.execute(
          (await import("drizzle-orm"))
            .sql`UPDATE "Import" SET "updatedAt" = ${sixMinutesAgo} WHERE id = ${id}`,
        )
      }
      const remove = vi.fn().mockResolvedValue(undefined)
      const stateByImportId = new Map([
        [live.importId, "active"],
        [finished.importId, "completed"],
      ])
      queueGetJob.mockImplementation((jobId: string) => {
        const state = [...stateByImportId].find(([importId]) =>
          jobId.includes(importId),
        )?.[1]
        return Promise.resolve(
          state
            ? { getState: () => Promise.resolve(state), remove }
            : undefined,
        )
      })
      queueAdd.mockClear()

      await importService.recoverStalledConversionEventImports()

      const requeued = queueAdd.mock.calls.map(
        ([, job]) => (job as { data: { importId: string } }).data.importId,
      )
      expect(requeued).not.toContain(live.importId)
      expect(requeued).toContain(finished.importId)
      expect(remove).toHaveBeenCalledTimes(1)
    })
  })

  describe("a preview and the per-destination slot", () => {
    test("a preview runs while a real import is active on the same destination; two real ones are still refused", async () => {
      const c = await seedDestination("preview-slot")
      await start(c)

      await expect(start(c)).rejects.toMatchObject({
        code: "conversionImportAlreadyRunning",
      })
      await expect(
        start(c, { meta: { ...meta, dryRun: true } }),
      ).resolves.toBeDefined()
      await expect(
        start(c, { meta: { ...meta, dryRun: true } }),
      ).resolves.toBeDefined()
    })

    test("previews count toward the workspace cap", async () => {
      const c = await seedDestination("preview-cap")
      await start(c)
      await start(c, { meta: { ...meta, dryRun: true } })
      await start(c, { meta: { ...meta, dryRun: true } })

      await expect(
        start(c, { meta: { ...meta, dryRun: true } }),
      ).rejects.toMatchObject({ code: "conversionImportLimitReached" })
    })
  })

  describe("a customer that cannot go as a chat event", () => {
    test("falls back to an in-store sale with its email, and is counted as offline", async () => {
      const { importId } = await start(a)
      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [
          row({
            rowNumber: 2,
            psid: "psid-1",
            email: "walk@example.com",
            occurredAt: daysAgo(20),
            eventId: "fb-age",
          }),
          row({
            rowNumber: 3,
            psid: "psid-1",
            email: "walk@example.com",
            eventName: "Loyalty Signup",
            value: undefined,
            currency: undefined,
            eventId: "fb-name",
          }),
          row({
            rowNumber: 4,
            psid: "psid-1",
            email: undefined,
            eventName: "Loyalty Signup",
            value: undefined,
            currency: undefined,
            eventId: "fb-none",
          }),
        ],
      )

      expect(reasons(outcomes)).toEqual(["offline", "offline", "invalid"])
      const stored = await db
        .select()
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.importId, importId))
      expect(stored).toHaveLength(2)
      expect(stored.every((event) => event.contactInboxId === null)).toBe(true)
      expect(stored.every((event) => event.source === "offline")).toBe(true)
      expect(
        stored.every((event) => event.actionSource === "physical_store"),
      ).toBe(true)
    })
  })

  describe("keys, codes and matching details", () => {
    test("every spelling of an event gives one key: OrderShipped and Order Shipped collide", async () => {
      const { importId } = await start(a)
      const at = daysAgo(1)

      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [
          row({
            rowNumber: 2,
            psid: "psid-1",
            email: undefined,
            eventId: undefined,
            orderId: "SO-77",
            eventName: "OrderShipped",
            value: undefined,
            currency: undefined,
            occurredAt: at,
          }),
          row({
            rowNumber: 3,
            psid: "psid-1",
            email: undefined,
            eventId: undefined,
            orderId: "SO-77",
            eventName: "Order Shipped",
            value: undefined,
            currency: undefined,
            occurredAt: at,
          }),
        ],
      )

      expect(reasons(outcomes)).toEqual(["matched", "duplicate"])
    })

    test("a row without an event or order id, and an order id that is too long, have their own codes", async () => {
      const { importId } = await start(a)

      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [
          row({
            rowNumber: 2,
            email: "k1@example.com",
            eventId: undefined,
            orderId: undefined,
          }),
          row({
            rowNumber: 3,
            email: "k2@example.com",
            eventId: "long-order",
            orderId: "x".repeat(500),
          }),
        ],
      )

      expect(outcomes.map((outcome) => outcome.error?.code)).toEqual([
        "eventIdentityRequired",
        "orderIdInvalid",
      ])
    })

    test("a restart whose matching changed counts the rows this import already wrote, not as duplicates", async () => {
      const { importId } = await start(a)
      const first = row({
        rowNumber: 2,
        psid: "psid-1",
        email: undefined,
        eventId: "chg-1",
      })
      expect(
        reasons(
          await processConversionEventImportBatch(await context(importId), [
            first,
          ]),
        ),
      ).toEqual(["matched"])

      // The same event now reads as an in-store sale (its chat is no longer matched).
      const changed = row({
        rowNumber: 2,
        psid: undefined,
        email: "chg@example.com",
        eventId: "chg-1",
      })
      const replay = await processConversionEventImportBatch(
        await context(importId),
        [changed],
      )

      expect(reasons(replay)).toEqual(["matched"])
      expect(replay[0]?.error).toBeUndefined()
    })

    test("an email is matched as typed or lower-cased", async () => {
      const { importId } = await start(a)

      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        [row({ rowNumber: 2, email: "  ANA@example.com ", eventId: "case-1" })],
      )

      expect(reasons(outcomes)).toEqual(["matched"])
    })

    test("without a timezone the import takes the workspace's; an unknown zone is refused", async () => {
      const tzWorkspace = await seedImportWorkspace(
        "import-db-tz",
        "Asia/Ho_Chi_Minh",
      )
      const c = await seedDestination("tz", tzWorkspace)
      const [file] = await db
        .insert(fileModel)
        .values({
          workspaceId: tzWorkspace,
          contextType: "import",
          subType: "conversionEvents",
          path: `import-db/tz-${Math.random()}.csv`,
          fileName: "tz.csv",
          mimeType: CSV_MIME,
        })
        .returning({ id: fileModel.id })

      await expect(
        importService.startConversionEventImport({
          workspaceId: tzWorkspace,
          userId: ownerId,
          fileId: file?.id ?? "",
          destinationKey: c.key,
          meta: { ...meta, timezone: "Mars/Olympus" },
        }),
      ).rejects.toMatchObject({ code: "conversionImportTimezoneInvalid" })
      const { importId } = await importService.startConversionEventImport({
        workspaceId: tzWorkspace,
        userId: ownerId,
        fileId: file?.id ?? "",
        destinationKey: c.key,
        meta,
      })

      const [stored] = await db
        .select({ meta: importModel.meta })
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(stored?.meta).toMatchObject({ timezone: "Asia/Ho_Chi_Minh" })
      await db.delete(workspaceModel).where(eq(workspaceModel.id, tzWorkspace))
    })
  })

  describe("who started an import", () => {
    const startedVia = async (importId: string) => {
      const [stored] = await db
        .select({ meta: importModel.meta })
        .from(importModel)
        .where(eq(importModel.id, importId))
      return (stored?.meta as { startedVia?: string } | undefined)?.startedVia
    }

    test("a member's start is marked `member` and a token's start `api`, so a deleted member is never shown as the API", async () => {
      const previewMeta = { ...meta, dryRun: true }
      const byMember = await start(a, { meta: previewMeta })
      const byToken = await start(a, { meta: previewMeta, userId: null })

      expect(await startedVia(byMember.importId)).toBe("member")
      expect(await startedVia(byToken.importId)).toBe("api")
    })
  })

  describe("send queue backpressure", () => {
    test("a congested queue stores nothing of the batch and stops the run (nothing is parked)", async () => {
      const { importId } = await start(a)
      const ctx = await context(importId)
      ctx.backpressure = { limit: 7 }
      sendQueueHasRoom.mockResolvedValue(false)

      await expect(
        processConversionEventImportBatch(ctx, [
          row({ rowNumber: 2, email: "bp1@example.com", eventId: "bp-1" }),
        ]),
      ).rejects.toBeInstanceOf(ConversionImportCongestedError)

      expect(sendQueueHasRoom).toHaveBeenCalledWith({ limit: 7 })
      expect(enqueueSendBulk).not.toHaveBeenCalled()
      expect(
        (await eventsOf(a.integrationId)).filter((e) =>
          e.sourceKey.endsWith(":bp-1"),
        ),
      ).toHaveLength(0)
    })

    test("a congested import goes back to pending with a delayed run, and the continuation counts every row once", async () => {
      const { importId } = await start(a)
      await claimRun(importId, new Date(0))
      const first = [
        row({ rowNumber: 2, email: "ct1@example.com", eventId: "ct-1" }),
      ]
      const second = [
        row({ rowNumber: 3, email: "ct2@example.com", eventId: "ct-2" }),
      ]

      // Run 1: the first batch has room, the second does not.
      const run1 = await context(importId)
      expect(
        reasons(await processConversionEventImportBatch(run1, first)),
      ).toEqual(["offline"])
      sendQueueHasRoom.mockResolvedValue(false)
      await expect(
        processConversionEventImportBatch(run1, second),
      ).rejects.toBeInstanceOf(ConversionImportCongestedError)
      queueAdd.mockClear()
      await importService.requeueCongestedConversionEventImport({
        importId,
        claimToken: tokenOf(importId),
      })

      const [handedBack] = await db
        .select({ status: importModel.status })
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(handedBack?.status).toBe("pending")
      expect(queueAdd).toHaveBeenCalledTimes(1)
      expect(queueAdd.mock.calls[0]?.[2]).toEqual({
        delay: CONVERSION_EVENT_IMPORT_CONTINUATION_DELAY_MS,
      })

      // Run 2 re-reads the file: the stored row is a replay (no queue check, still congested), the new one is stored.
      expect(await claimRun(importId, new Date(0))).toBe(true)
      const run2 = await context(importId)
      expect(
        reasons(await processConversionEventImportBatch(run2, first)),
      ).toEqual(["offline"])
      sendQueueHasRoom.mockResolvedValue(true)
      expect(
        reasons(await processConversionEventImportBatch(run2, second)),
      ).toEqual(["offline"])

      const stored = (await eventsOf(a.integrationId)).filter(
        (e) => e.importId === importId,
      )
      expect(stored.map((e) => e.sourceKey).sort()).toEqual(
        [`ext:${a.metaResourceId}:ct-1`, `ext:${a.metaResourceId}:ct-2`].sort(),
      )
    })

    test("the delayed run and the recovery sweep cannot both run the import: the claim has one winner", async () => {
      const { importId } = await start(a)
      const staleBefore = new Date(Date.now() - 5 * 60 * 1000)

      const claims = await Promise.all([
        claimRun(importId, staleBefore),
        claimRun(importId, staleBefore),
      ])

      expect(claims.filter(Boolean)).toHaveLength(1)
    })

    test("a batch of pure replays does not look at the queue", async () => {
      const { importId } = await start(a)
      const rows = [
        row({ rowNumber: 2, email: "rp@example.com", eventId: "rp-1" }),
      ]
      await processConversionEventImportBatch(await context(importId), rows)
      sendQueueHasRoom.mockClear()
      sendQueueHasRoom.mockResolvedValue(false)

      const outcomes = await processConversionEventImportBatch(
        await context(importId),
        rows,
      )

      expect(reasons(outcomes)).toEqual(["offline"])
      expect(sendQueueHasRoom).not.toHaveBeenCalled()
    })

    test("a dry run never looks at the queue", async () => {
      const { importId } = await start(a, { meta: { ...meta, dryRun: true } })

      await processConversionEventImportBatch(
        await context(importId, { dryRun: true }),
        [row({ rowNumber: 2, email: "bp2@example.com", eventId: "bp-2" })],
      )

      expect(sendQueueHasRoom).not.toHaveBeenCalled()
    })

    test("a cancel that came in while the run stopped for congestion ends the import cancelled", async () => {
      const { importId } = await start(a)
      await claimRun(importId, new Date(0))
      await importService.requestCancel({ workspaceId, importId })
      queueAdd.mockClear()

      await importService.requeueCongestedConversionEventImport({
        importId,
        claimToken: tokenOf(importId),
      })

      const [stored] = await db
        .select({ status: importModel.status })
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(stored?.status).toBe("cancelled")
      expect(queueAdd).not.toHaveBeenCalled()
    })
  })

  describe("ownership of a run", () => {
    const staleRun = async (name: string) => {
      const c = await seedDestination(name)
      const { importId } = await start(c)
      await claimRun(importId, new Date(0))
      await db.execute(
        sql`UPDATE "Import" SET "updatedAt" = ${new Date(Date.now() - 6 * 60 * 1000)} WHERE id = ${importId}`,
      )
      return importId
    }

    test("a stale processing import whose cancel was requested ends cancelled instead of running again", async () => {
      const importId = await staleRun("stale-cancel")
      await importService.requestCancel({ workspaceId, importId })
      await db.execute(
        sql`UPDATE "Import" SET "updatedAt" = ${new Date(Date.now() - 6 * 60 * 1000)} WHERE id = ${importId}`,
      )

      const claimed = await claimRun(
        importId,
        new Date(Date.now() - 5 * 60 * 1000),
      )

      expect(claimed).toBe(false)
      const [stored] = await db
        .select({ status: importModel.status })
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(stored?.status).toBe("cancelled")
    })

    test("a late progress flush after the terminal write changes nothing, and tells the run to stop", async () => {
      const c = await seedDestination("late-flush")
      const { importId } = await start(c)
      await claimRun(importId, new Date(0))
      await importRepository.finalizeProcessing({
        importId,
        claimToken: tokenOf(importId),
        status: "completed",
        counters: { processed: 5, success: 5, failed: 0 },
        errorSample: [],
        errorMessage: null,
        resultSummary: { countsByReason: { offline: 5 } },
      })

      await importService.flushProgress({
        importId,
        counters: { processed: 99, success: 1, failed: 98 },
        errorSample: [{ row: 2, reason: "late" }],
      })

      const [stored] = await db
        .select()
        .from(importModel)
        .where(eq(importModel.id, importId))
      expect(stored).toMatchObject({
        status: "completed",
        processedCount: 5,
        successCount: 5,
        failedCount: 0,
        errorSample: [],
      })
      expect(
        await importRepository.isRunStopRequested({
          importId,
          claimToken: tokenOf(importId),
        }),
      ).toBe(true)
    })

    test("a run that failed outside the pipeline ends failed only while processing", async () => {
      const pending = await start(await seedDestination("fail-pending"))
      const running = await start(await seedDestination("fail-running"))
      await claimRun(running.importId, new Date(0))

      await importService.failConversionEventRun(
        pending.importId,
        "boom",
        "any-token",
      )
      await importService.failConversionEventRun(
        running.importId,
        "boom",
        tokenOf(running.importId),
      )

      const status = async (id: string) =>
        (
          await db
            .select({ status: importModel.status })
            .from(importModel)
            .where(eq(importModel.id, id))
        )[0]?.status
      expect(await status(pending.importId)).toBe("pending")
      expect(await status(running.importId)).toBe("failed")
      // A finished import is never rewritten.
      await importService.failConversionEventRun(
        running.importId,
        "again",
        tokenOf(running.importId),
      )
      expect(await status(running.importId)).toBe("failed")
    })
  })

  describe("the recovery sweep and frozen workspaces", () => {
    test("a frozen workspace's stalled imports do not keep the others from being re-queued", async () => {
      const frozenWorkspace = await seedImportWorkspace("import-db-frozen")
      frozenWorkspaces.add(frozenWorkspace)
      const old = new Date(Date.now() - 60 * 60 * 1000)
      const seedStalled = async (
        inWorkspaceId: string,
        label: string,
        updatedAt: Date,
      ) => {
        const destination = await seedDestination(label, inWorkspaceId)
        const [file] = await db
          .insert(fileModel)
          .values({
            workspaceId: inWorkspaceId,
            contextType: "import",
            subType: "conversionEvents",
            path: `import-db/sweep-${Math.random()}.csv`,
            fileName: "s.csv",
            mimeType: CSV_MIME,
          })
          .returning({ id: fileModel.id })
        const [created] = await db
          .insert(importModel)
          .values({
            workspaceId: inWorkspaceId,
            fileId: file?.id ?? "",
            inboxId: destination.inboxId,
            type: "conversionEvents",
            format: "csv",
            status: "pending",
            meta: { ...meta, timezone: "UTC" },
            resultSummary: {},
          })
          .returning({ id: importModel.id })
        await db.execute(
          sql`UPDATE "Import" SET "updatedAt" = ${updatedAt} WHERE id = ${created?.id ?? ""}`,
        )
        return created?.id ?? ""
      }
      const frozenIds = [
        await seedStalled(
          frozenWorkspace,
          "fz-1",
          new Date(old.getTime() - 3000),
        ),
        await seedStalled(
          frozenWorkspace,
          "fz-2",
          new Date(old.getTime() - 2000),
        ),
      ]
      const activeId = await seedStalled(workspaceId, "fz-active", old)
      // Anything else stalled in this database must not matter: only ours are checked.
      const queuedIds = (): string[] =>
        queueAdd.mock.calls.map(
          ([, job]) => (job as { data: { importId: string } }).data.importId,
        )

      queueAdd.mockClear()
      await importService.recoverStalledConversionEventImports(2)
      const firstPass = queuedIds()
      queueAdd.mockClear()
      await importService.recoverStalledConversionEventImports(2)
      const secondPass = queuedIds()

      expect(
        frozenIds.some((id) => [...firstPass, ...secondPass].includes(id)),
      ).toBe(false)
      // The frozen ones were rotated behind: the active one is reached.
      expect([...firstPass, ...secondPass]).toContain(activeId)
      await db
        .delete(workspaceModel)
        .where(eq(workspaceModel.id, frozenWorkspace))
    })
  })
})

describe.skipIf(!databaseUrl)("a stalled import worker (database)", () => {
  test("a batch of the run that lost the import is refused: nothing stored, nothing counted for the new run", async () => {
    const ownerId = await seedOwner(
      db,
      `fence-${Date.now()}-${Math.random()}@example.test`,
    )
    const workspaceId = await seedWorkspace(db, {
      name: "fence",
      ownerId,
      targetCountry: "VN",
    })
    try {
      const pageId = `page-fence-${Math.random()}`
      const inboxId = await seedInbox(db, {
        name: "fence",
        channel: "messenger",
        sourceId: `fence-${Math.random()}`,
        workspaceId,
      })
      await seedMessengerIntegration(db, {
        pageId,
        name: "fence",
        workspaceId,
        inboxId,
        datasetId: "ds-fence",
        hasCapiScope: true,
      })
      const [file] = await db
        .insert(fileModel)
        .values({
          workspaceId,
          contextType: "import",
          subType: "conversionEvents",
          path: `fence/${Math.random()}.csv`,
          fileName: "s.csv",
          mimeType: CSV_MIME,
        })
        .returning({ id: fileModel.id })
      const [imported] = await db
        .insert(importModel)
        .values({
          workspaceId,
          fileId: file?.id ?? "",
          inboxId,
          type: "conversionEvents",
          format: "csv",
          status: "processing",
          claimToken: "run-b",
          meta: {
            timezone: "UTC",
            columnMap: { eventTime: "time", email: "email" },
            allowDuplicates: false,
            dryRun: false,
          },
        })
        .returning({ id: importModel.id })
      const importId = imported?.id ?? ""
      const prepare = async (claimToken: string) => {
        const prepared = await prepareConversionEventImport({
          importId,
          claimToken,
          workspaceId,
          userId: ownerId,
          inboxId,
          settings: { allowDuplicates: false, dryRun: false },
        })
        if (!prepared.ok) {
          throw new Error(prepared.reason)
        }
        return prepared.context
      }
      const rows = [
        {
          rowNumber: 2,
          eventId: "fence-1",
          eventName: "purchase",
          occurredAt: new Date(Date.now() - DAY),
          email: "fence@example.com",
          value: "10.00",
          currency: "USD",
        },
      ]
      enqueueSendBulk.mockResolvedValue(undefined)
      sendQueueHasRoom.mockResolvedValue(true)
      const stored = () =>
        db
          .select()
          .from(metaCapiEventModel)
          .where(eq(metaCapiEventModel.workspaceId, workspaceId))

      await expect(
        processConversionEventImportBatch(await prepare("run-a"), rows),
      ).rejects.toBeInstanceOf(ConversionImportRunLostError)
      expect(await stored()).toHaveLength(0)

      const outcomes = await processConversionEventImportBatch(
        await prepare("run-b"),
        rows,
      )
      expect(outcomes.map((o) => o.reason)).toEqual(["offline"])
      expect(await stored()).toHaveLength(1)
      // The stale run's terminal and failure writes touch nothing; the new run finishes.
      expect(
        await importRepository.finalizeProcessing({
          importId,
          claimToken: "run-a",
          status: "failed",
          counters: { processed: 0, success: 0, failed: 0 },
          errorSample: [],
          errorMessage: "late",
          resultSummary: {},
        }),
      ).toBe(false)
    } finally {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    }
  })
})
