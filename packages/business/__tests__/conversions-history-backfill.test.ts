import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordAdsEventsByIds: vi.fn(),
  recordAdsEventsFromId: vi.fn(),
  findBackfillState: vi.fn(),
  markBackfillStarted: vi.fn(),
  listMetaCapiBackfillBatch: vi.fn(),
  listMetaCapiFinalPass: vi.fn(),
  listAdsConversionBackfillBatch: vi.fn(),
  listAdsConversionFinalPass: vi.fn(),
  insertBackfillBatch: vi.fn(),
  saveBackfillCursor: vi.fn(),
  saveBackfillSummaryProgress: vi.fn(),
  markBackfillDone: vi.fn(),
  touchDirty: vi.fn(),
  listTimezones: vi.fn(),
  lockTimezoneShared: vi.fn(),
  advanceLastSent: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (tx: undefined) => unknown) => run(undefined) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionEventRepository: {
    findBackfillState: mocks.findBackfillState,
    markBackfillStarted: mocks.markBackfillStarted,
    listMetaCapiBackfillBatch: mocks.listMetaCapiBackfillBatch,
    listMetaCapiFinalPass: mocks.listMetaCapiFinalPass,
    listAdsConversionBackfillBatch: mocks.listAdsConversionBackfillBatch,
    listAdsConversionFinalPass: mocks.listAdsConversionFinalPass,
    insertBackfillBatch: mocks.insertBackfillBatch,
    saveBackfillCursor: mocks.saveBackfillCursor,
    saveBackfillSummaryProgress: mocks.saveBackfillSummaryProgress,
    markBackfillDone: mocks.markBackfillDone,
  },
  contactConversionRepository: {
    recordAdsEventsByIds: mocks.recordAdsEventsByIds,
    recordAdsEventsFromId: mocks.recordAdsEventsFromId,
  },
  conversionStatRepository: {
    touchDirty: mocks.touchDirty,
    lockTimezoneShared: mocks.lockTimezoneShared,
  },
  workspaceRepository: { listTimezones: mocks.listTimezones },
  metaCapiDestinationRepository: { advanceLastSent: mocks.advanceLastSent },
}))
vi.mock("../src/conversions/history-row", () => ({
  // The real rule is covered with the terminal transition; here every row is a production send.
  lastSentOfHistoryRow: (row: {
    integrationId: string
    workspaceId: string
  }) => ({
    workspaceId: row.workspaceId,
    channel: "whatsapp",
    integrationId: row.integrationId,
    sentAt: new Date("2026-12-01T00:00:00Z"),
  }),
  toMetaCapiHistoryRow: (event: { id: string; workspaceId: string }) => ({
    id: `mc_${event.id}`,
    workspaceId: event.workspaceId,
  }),
  toAdsConversionHistoryRow: (event: { id: string; workspaceId: string }) => ({
    id: `ac_${event.id}`,
    workspaceId: event.workspaceId,
  }),
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { runConversionHistoryBackfill, BACKFILL_BATCH_SIZE, BACKFILL_GRACE_MS } =
  await import("../src/conversions/history-backfill")

const NOW = new Date("2026-12-04T10:00:00Z")
const STARTED = new Date(NOW.getTime() - BACKFILL_GRACE_MS - 1000)

const source = (id: string, occurredAt = new Date("2026-12-01T00:00:00Z")) => ({
  event: {
    id,
    workspaceId: "1",
    updatedAt: new Date("2026-12-02T00:00:00Z"),
    occurredAt,
  },
  inboxId: "5",
  contactId: "6",
})

const state = (over: object = {}) => ({
  store: "metaCapi",
  cursorId: null,
  startedAt: STARTED,
  doneAt: null,
  ...over,
})

const page = (sources: ReturnType<typeof source>[]) => ({
  sources,
  next: sources.length
    ? { updatedAt: "2026-12-03 10:00:00.123456+00", id: "cursor" }
    : null,
})

const emptyEverywhere = () => {
  for (const list of [
    mocks.listMetaCapiBackfillBatch,
    mocks.listAdsConversionBackfillBatch,
  ]) {
    list.mockResolvedValue([])
  }
  for (const list of [
    mocks.listMetaCapiFinalPass,
    mocks.listAdsConversionFinalPass,
  ]) {
    list.mockResolvedValue(page([]))
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  emptyEverywhere()
  mocks.recordAdsEventsByIds.mockResolvedValue(undefined)
  mocks.recordAdsEventsFromId.mockResolvedValue(null)
  mocks.findBackfillState.mockResolvedValue(state())
  mocks.insertBackfillBatch.mockImplementation(async (rows: object[]) =>
    rows.map((row: { id?: string }) => ({
      workspaceId: "1",
      occurredAt: new Date("2026-12-03T23:30:00Z"),
      integrationId: row.id,
    })),
  )
  mocks.listTimezones.mockResolvedValue([
    { id: "1", timezone: "Asia/Kathmandu" },
  ])
})

describe("runConversionHistoryBackfill", () => {
  test("a store that is done is not touched", async () => {
    mocks.findBackfillState.mockResolvedValue(state({ doneAt: NOW }))

    const summary = await runConversionHistoryBackfill(() => NOW)

    expect(summary).toEqual({ metaCapi: "done", adsConversion: "done" })
    expect(mocks.listMetaCapiBackfillBatch).not.toHaveBeenCalled()
    expect(mocks.markBackfillDone).not.toHaveBeenCalled()
  })

  test("the first run records the start", async () => {
    mocks.findBackfillState
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(state({ startedAt: NOW }))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(state({ startedAt: NOW }))

    const summary = await runConversionHistoryBackfill(() => NOW)

    expect(mocks.markBackfillStarted).toHaveBeenCalledWith("metaCapi")
    expect(mocks.markBackfillStarted).toHaveBeenCalledWith("adsConversion")
    expect(summary.metaCapi).toBe("waitingForGrace")
  })

  test("copies a batch from the saved cursor, marks the inserted rows' local days dirty and moves the cursor in the same transaction", async () => {
    mocks.findBackfillState.mockResolvedValue(state({ cursorId: "100" }))
    mocks.listMetaCapiBackfillBatch
      .mockResolvedValueOnce([source("101"), source("102")])
      .mockResolvedValueOnce([])

    await runConversionHistoryBackfill(() => NOW)

    expect(mocks.listMetaCapiBackfillBatch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ afterId: "100", limit: BACKFILL_BATCH_SIZE }),
    )
    expect(mocks.listMetaCapiBackfillBatch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ afterId: "102" }),
    )
    // 23:30 UTC is already 2026-12-04 in +05:45.
    expect(mocks.touchDirty).toHaveBeenCalledWith(
      [{ workspaceId: "1", localDate: "2026-12-04" }],
      undefined,
    )
    expect(mocks.saveBackfillCursor).toHaveBeenCalledWith(
      { store: "metaCapi", cursorId: "102" },
      undefined,
    )
    // The shared zone lock comes before the insert (which locks the Workspace row
    // through its foreign key) and before the zone read, in the transaction.
    expect(mocks.lockTimezoneShared).toHaveBeenCalledWith(["1"], undefined)
    const lockedAt = mocks.lockTimezoneShared.mock.invocationCallOrder[0] ?? 0
    expect(lockedAt).toBeLessThan(
      mocks.insertBackfillBatch.mock.invocationCallOrder[0] ?? 0,
    )
    expect(lockedAt).toBeLessThan(
      mocks.listTimezones.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("advances the destinations' last sent once per batch, from the rows it inserted only", async () => {
    mocks.findBackfillState.mockResolvedValue(state({ cursorId: "100" }))
    mocks.listMetaCapiBackfillBatch
      .mockResolvedValueOnce([source("101"), source("102")])
      .mockResolvedValueOnce([])
    // A live write already recorded 101 (it conflicts), so only 102 is inserted.
    mocks.insertBackfillBatch.mockImplementation(
      async (rows: { id: string }[]) =>
        rows
          .filter((row) => row.id !== "mc_101")
          .map((row) => ({
            workspaceId: "1",
            occurredAt: new Date("2026-12-03T23:30:00Z"),
            integrationId: row.id,
          })),
    )

    await runConversionHistoryBackfill(() => NOW)

    expect(mocks.advanceLastSent).toHaveBeenCalledTimes(1)
    expect(mocks.advanceLastSent).toHaveBeenCalledWith(
      [expect.objectContaining({ integrationId: "mc_102" })],
      undefined,
    )
  })

  describe("the per-contact summary of the Auto send store", () => {
    const adsSource = (
      id: string,
      over: { capiStatus?: string; occurredAt?: Date } = {},
    ) => ({
      ...source(id, over.occurredAt),
      event: {
        ...source(id, over.occurredAt).event,
        capiStatus: over.capiStatus ?? "sent",
      },
    })

    test("covers every listed row, pending and older than 13 months included, and copies only the terminal recent ones into history", async () => {
      mocks.findBackfillState.mockImplementation((store: string) =>
        Promise.resolve(
          store === "adsConversion" ? state({ store }) : state({ doneAt: NOW }),
        ),
      )
      mocks.listAdsConversionBackfillBatch
        .mockResolvedValueOnce([
          adsSource("1"),
          adsSource("2", { capiStatus: "pending" }),
          adsSource("3", { occurredAt: new Date("2024-01-01T00:00:00Z") }),
        ])
        .mockResolvedValueOnce([])

      await runConversionHistoryBackfill(() => NOW)

      expect(mocks.recordAdsEventsByIds).toHaveBeenCalledWith(
        ["1", "2", "3"],
        undefined,
      )
      const copied = mocks.insertBackfillBatch.mock.calls.flatMap(
        ([rows]) => rows as { id: string }[],
      )
      expect(copied.map((row) => row.id)).toEqual(["ac_1"])
      expect(mocks.saveBackfillCursor).toHaveBeenCalledWith(
        { store: "adsConversion", cursorId: "3" },
        undefined,
      )
    })

    test("doneAt waits for the summary's own final pass over the rows created since the backfill began", async () => {
      mocks.findBackfillState.mockImplementation((store: string) =>
        Promise.resolve(
          store === "adsConversion" ? state({ store }) : state({ doneAt: NOW }),
        ),
      )
      mocks.recordAdsEventsFromId
        .mockResolvedValueOnce("50")
        .mockResolvedValueOnce(null)

      await runConversionHistoryBackfill(() => NOW)

      expect(mocks.recordAdsEventsFromId).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          afterId: null,
          fromId: expect.any(String),
        }),
      )
      expect(mocks.recordAdsEventsFromId).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ afterId: "50" }),
      )
      expect(mocks.markBackfillDone).toHaveBeenCalledWith("adsConversion")
    })
  })

  describe("the summary pass's saved progress", () => {
    const adsOnly = (over: object = {}) =>
      mocks.findBackfillState.mockImplementation((store: string) =>
        Promise.resolve(
          store === "adsConversion"
            ? state({ store, ...over })
            : state({ doneAt: NOW }),
        ),
      )

    test("the first run fixes the upper id once and saves the cursor after every batch", async () => {
      adsOnly()
      mocks.recordAdsEventsFromId
        .mockResolvedValueOnce("50")
        .mockResolvedValueOnce("90")
        .mockResolvedValueOnce(null)

      await runConversionHistoryBackfill(() => NOW)

      const upTo = mocks.recordAdsEventsFromId.mock.calls[0]?.[0].upToId
      expect(upTo).toEqual(expect.any(String))
      expect(
        mocks.recordAdsEventsFromId.mock.calls.map(([call]) => call.upToId),
      ).toEqual([upTo, upTo, upTo])
      expect(
        mocks.saveBackfillSummaryProgress.mock.calls.map(([call]) => [
          call.summaryCursorId,
          call.summaryUpToId,
        ]),
      ).toEqual([
        [null, upTo],
        ["50", upTo],
        ["90", upTo],
      ])
      expect(mocks.markBackfillDone).toHaveBeenCalledWith("adsConversion")
    })

    test("an interrupted run resumes from the saved cursor and range, never rescanning the prefix", async () => {
      adsOnly({ summaryCursorId: "90", summaryUpToId: "777" })
      mocks.recordAdsEventsFromId.mockResolvedValueOnce(null)

      await runConversionHistoryBackfill(() => NOW)

      expect(mocks.recordAdsEventsFromId).toHaveBeenCalledTimes(1)
      expect(mocks.recordAdsEventsFromId).toHaveBeenCalledWith(
        expect.objectContaining({ afterId: "90", upToId: "777" }),
      )
      // The range was already fixed: it is not captured again.
      expect(mocks.saveBackfillSummaryProgress).not.toHaveBeenCalled()
      expect(mocks.markBackfillDone).toHaveBeenCalledWith("adsConversion")
    })

    test("a pass that runs out of time is not done, and the next run continues it to the fixed end even while rows keep arriving", async () => {
      const stored = {
        summaryCursorId: null as string | null,
        summaryUpToId: null as string | null,
      }
      mocks.findBackfillState.mockImplementation((store: string) =>
        Promise.resolve(
          store === "adsConversion"
            ? state({ store, ...stored })
            : state({ doneAt: NOW }),
        ),
      )
      mocks.saveBackfillSummaryProgress.mockImplementation(
        (input: { summaryCursorId: string | null; summaryUpToId: string }) => {
          stored.summaryCursorId = input.summaryCursorId
          stored.summaryUpToId = input.summaryUpToId
          return Promise.resolve()
        },
      )
      // Rows keep arriving, but only ids up to the fixed end are ever requested: the
      // table holds ids 1000..5000 inside the range, whatever arrives after it.
      let timeUp = false
      const serve = (input: { afterId: string | null }) => {
        const next = Number(input.afterId ?? 0) + 1000
        return Promise.resolve(next <= 5000 ? String(next) : null)
      }
      // Run 1 has time for one batch only: the clock jumps past the deadline after it.
      mocks.recordAdsEventsFromId.mockImplementation(
        (input: { afterId: string | null }) => {
          timeUp = true
          return serve(input)
        },
      )
      const clock = () => (timeUp ? new Date(NOW.getTime() + 10 * 60_000) : NOW)

      const first = await runConversionHistoryBackfill(clock, 60_000)
      expect(first.adsConversion).toBe("finalPass")
      expect(mocks.markBackfillDone).not.toHaveBeenCalledWith("adsConversion")
      const savedUpTo = stored.summaryUpToId

      mocks.recordAdsEventsFromId.mockImplementation(serve)
      const second = await runConversionHistoryBackfill(() => NOW)
      expect(second.adsConversion).toBe("done")
      expect(stored.summaryUpToId).toBe(savedUpTo)
      expect(
        new Set(mocks.recordAdsEventsFromId.mock.calls.map(([c]) => c.upToId))
          .size,
      ).toBe(1)
      expect(mocks.markBackfillDone).toHaveBeenCalledWith("adsConversion")
    })
  })

  test("rows older than 13 months are never requested", async () => {
    await runConversionHistoryBackfill(() => NOW)

    expect(mocks.listMetaCapiBackfillBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        occurredSince: new Date("2025-11-04T10:00:00Z"),
      }),
    )
  })

  test("a row a live write already recorded adds no dirty day", async () => {
    mocks.listMetaCapiBackfillBatch
      .mockResolvedValueOnce([source("101")])
      .mockResolvedValueOnce([])
    mocks.insertBackfillBatch.mockResolvedValue([])

    await runConversionHistoryBackfill(() => NOW)

    expect(mocks.touchDirty).toHaveBeenCalledWith([], undefined)
  })

  test("before the grace window passes the final pass does not run and doneAt stays unset", async () => {
    mocks.findBackfillState.mockResolvedValue(
      state({
        startedAt: new Date(NOW.getTime() - BACKFILL_GRACE_MS + 60_000),
      }),
    )

    const summary = await runConversionHistoryBackfill(() => NOW)

    expect(summary).toEqual({
      metaCapi: "waitingForGrace",
      adsConversion: "waitingForGrace",
    })
    expect(mocks.listMetaCapiFinalPass).not.toHaveBeenCalled()
    expect(mocks.markBackfillDone).not.toHaveBeenCalled()
  })

  test("a final pass that finds nothing sets doneAt for each store", async () => {
    const summary = await runConversionHistoryBackfill(() => NOW)

    expect(mocks.listMetaCapiFinalPass).toHaveBeenCalledWith(
      expect.objectContaining({ updatedSince: STARTED }),
    )
    expect(mocks.markBackfillDone).toHaveBeenCalledWith("metaCapi")
    expect(mocks.markBackfillDone).toHaveBeenCalledWith("adsConversion")
    expect(summary).toEqual({ metaCapi: "done", adsConversion: "done" })
  })

  test("a final pass that copied a row that had no history is not clean: doneAt waits for the next pass", async () => {
    mocks.listMetaCapiFinalPass
      .mockResolvedValueOnce(page([source("201")]))
      .mockResolvedValueOnce(page([]))

    const summary = await runConversionHistoryBackfill(() => NOW)

    expect(mocks.listMetaCapiFinalPass).toHaveBeenCalledTimes(2)
    // The second page continues after the first one's last row instead of rescanning from the start.
    expect(mocks.listMetaCapiFinalPass).toHaveBeenLastCalledWith(
      expect.objectContaining({
        after: { updatedAt: "2026-12-03 10:00:00.123456+00", id: "cursor" },
      }),
    )
    expect(mocks.markBackfillDone).not.toHaveBeenCalledWith("metaCapi")
    expect(summary.metaCapi).toBe("finalPass")
  })

  test("the final pass never asks for rows past the raw retention", async () => {
    await runConversionHistoryBackfill(() => NOW)

    expect(mocks.listMetaCapiFinalPass).toHaveBeenCalledWith({
      updatedSince: STARTED,
      after: null,
      occurredSince: new Date("2025-11-04T10:00:00Z"),
      limit: BACKFILL_BATCH_SIZE,
    })
  })
})
