import { Readable } from "node:stream"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type {
  ImportRow,
  ImportTypeHandler,
} from "../src/default/handlers/imports/base-import"

const mocks = vi.hoisted(() => ({
  createImportRowParser: vi.fn(),
  processConversionEventImportBatch: vi.fn(),
  prepareConversionEventImport: vi.fn(),
  claimConversionEventsRun: vi.fn(),
  isRunStopRequested: vi.fn(),
  finalizeProcessing: vi.fn(),
  markProcessing: vi.fn(),
  complete: vi.fn(),
  fail: vi.fn(),
  flushProgress: vi.fn(),
  requeueCongested: vi.fn(),
}))
class CongestedError extends Error {}

vi.mock("@chatbotx.io/business/import", () => ({
  CONVERSION_EVENT_IMPORT_STALE_AFTER_MS: 5 * 60 * 1000,
  importService: {
    markProcessing: mocks.markProcessing,
    complete: mocks.complete,
    fail: mocks.fail,
    flushProgress: mocks.flushProgress,
    requeueCongestedConversionEventImport: mocks.requeueCongested,
    claimConversionEventRun: mocks.claimConversionEventsRun,
    isConversionEventRunStopRequested: mocks.isRunStopRequested,
    finalizeConversionEventRun: mocks.finalizeProcessing,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: vi.fn() },
}))
vi.mock("@chatbotx.io/business/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business/errors")>()),
  toPublicErrorMessage: (error: unknown, fallback: string) =>
    [error]
      .map((value) => (value instanceof Error ? value.message : value))
      .find((value): value is string => typeof value === "string") ?? fallback,
}))
class RunLostError extends Error {}
vi.mock("@chatbotx.io/business/meta-conversions/bulk-store", () => ({
  ConversionImportRunLostError: RunLostError,
}))
vi.mock(
  "@chatbotx.io/business/meta-conversions/conversion-event-import",
  () => ({
    ConversionImportCongestedError: CongestedError,
    prepareConversionEventImport: mocks.prepareConversionEventImport,
    processConversionEventImportBatch: mocks.processConversionEventImportBatch,
  }),
)
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    headObject: vi.fn().mockResolvedValue({ ContentLength: 5 }),
    getObjectStream: vi.fn(async () => ({
      contentLength: 5,
      stream: Readable.from(["file"]),
    })),
  },
}))
vi.mock("@chatbotx.io/imports/parsers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/imports/parsers")>()),
  createImportRowParser: (...args: unknown[]) =>
    mocks.createImportRowParser(...args),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { runImportPipeline } = await import(
  "../src/default/handlers/imports/base-import"
)
const { conversionEventsImportHandler } = await import(
  "../src/default/handlers/imports/handler/conversion-events/handler"
)

const BATCH = 1000
const CLAIM = "claim-1"

const importRow = (over: Partial<ImportRow> = {}): ImportRow =>
  ({
    id: "import-1",
    workspaceId: "ws-1",
    userId: "user-1",
    inboxId: "inbox-1",
    type: "conversionEvents",
    format: "csv",
    meta: {
      timezone: "UTC",
      columnMap: { eventTime: "Time", email: "Email", eventName: "Event" },
    },
    file: { path: "imports/sales.csv" },
    ...over,
  }) as ImportRow

const rowsOf = (count: number) =>
  Readable.from(
    Array.from({ length: count }, (_, index) => ({
      Time: "2026-11-20 10:00",
      Email: `c${index}@example.com`,
      Event: "purchase",
    })),
  )

const outcomesFor = (reasons: string[]) =>
  reasons.map((reason, index) => ({
    rowNumber: index + 2,
    reason,
    ...(reason === "matched" || reason === "offline"
      ? {}
      : { error: { code: "x", message: `row ${reason}` } }),
  }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.claimConversionEventsRun.mockResolvedValue(true)
  mocks.isRunStopRequested.mockResolvedValue(false)
  mocks.finalizeProcessing.mockResolvedValue(true)
  mocks.markProcessing.mockResolvedValue(undefined)
  mocks.flushProgress.mockResolvedValue(undefined)
  mocks.prepareConversionEventImport.mockResolvedValue({
    ok: true,
    context: { importId: "import-1" },
  })
  mocks.processConversionEventImportBatch.mockImplementation(
    async (_ctx: unknown, rows: unknown[]) =>
      outcomesFor(rows.map(() => "offline")),
  )
  mocks.createImportRowParser.mockImplementation(() => rowsOf(1))
})

describe("conversion events import run", () => {
  test("an import whose file is gone is claimed, then ended failed through the fenced write", async () => {
    await runImportPipeline(
      { ...importRow(), file: null },
      conversionEventsImportHandler,
      CLAIM,
    )

    expect(mocks.claimConversionEventsRun).toHaveBeenCalledOnce()
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        importId: "import-1",
        claimToken: CLAIM,
        status: "failed",
      }),
    )
    expect(mocks.fail).not.toHaveBeenCalled()
    expect(mocks.prepareConversionEventImport).not.toHaveBeenCalled()
  })

  test("an unknown format is ended the same way after the claim", async () => {
    await runImportPipeline(
      Object.assign(importRow(), { format: "pdf" }),
      conversionEventsImportHandler,
      CLAIM,
    )

    expect(mocks.claimConversionEventsRun).toHaveBeenCalledOnce()
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ claimToken: CLAIM, status: "failed" }),
    )
  })

  test("completes through the conditional finalize with the counters and a summary per reason", async () => {
    mocks.processConversionEventImportBatch.mockResolvedValue(
      outcomesFor(["matched", "offline", "duplicate", "expired"]),
    )
    mocks.createImportRowParser.mockImplementation(() => rowsOf(4))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith({
      importId: "import-1",
      claimToken: CLAIM,
      status: "completed",
      counters: { processed: 4, success: 2, failed: 2 },
      errorSample: [
        { row: 4, reason: "row duplicate", code: "x" },
        { row: 5, reason: "row expired", code: "x" },
      ],
      errorMessage: null,
      resultSummary: {
        countsByReason: { matched: 1, offline: 1, duplicate: 1, expired: 1 },
      },
    })
    // The generic unconditional writes are not used.
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.markProcessing).not.toHaveBeenCalled()
  })

  test("rows the file itself makes unusable are counted by reason without reaching the matcher", async () => {
    mocks.createImportRowParser.mockImplementation(() =>
      Readable.from([
        { Time: "yesterday", Email: "a@example.com" },
        { Time: "2026-11-20 10:00" },
        { Time: "2026-11-20 10:00", Email: "b@example.com", Event: "lead" },
      ]),
    )
    mocks.processConversionEventImportBatch.mockResolvedValue(
      outcomesFor(["offline"]),
    )

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(
      mocks.processConversionEventImportBatch.mock.calls[0]?.[1],
    ).toHaveLength(1)
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        counters: { processed: 3, success: 1, failed: 2 },
        resultSummary: {
          countsByReason: { invalid: 1, identityNotFound: 1, offline: 1 },
        },
      }),
    )
  })

  test("an unreadable row is kept with a stable code beside the English reason", async () => {
    mocks.createImportRowParser.mockImplementation(() =>
      Readable.from([
        { Time: "yesterday", Email: "a@example.com" },
        { Time: "2026-11-20 10:00" },
      ]),
    )

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        errorSample: [
          {
            row: 2,
            code: "rowEventTimeInvalid",
            reason: expect.stringContaining("event time"),
          },
          {
            row: 3,
            code: "rowNoCustomer",
            reason: expect.stringContaining("PSID, phone or email"),
          },
        ],
      }),
    )
  })

  test("a request to cancel ends the run between batches as cancelled, keeping the counters so far", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH * 3))
    // Checked after a full batch and at every progress flush (each 500 rows).
    mocks.isRunStopRequested
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    // The 500 rows read after the last batch were never stored: not processed.
    expect(mocks.processConversionEventImportBatch).toHaveBeenCalledTimes(1)
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "cancelled",
        counters: { processed: BATCH, success: BATCH, failed: 0 },
        errorMessage: null,
      }),
    )
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  test("an import another worker owns (or already finished) is left untouched", async () => {
    mocks.claimConversionEventsRun.mockResolvedValue(false)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.prepareConversionEventImport).not.toHaveBeenCalled()
    expect(mocks.createImportRowParser).not.toHaveBeenCalled()
    expect(mocks.finalizeProcessing).not.toHaveBeenCalled()
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  test("a destination that is gone fails the import without reading the file", async () => {
    mocks.prepareConversionEventImport.mockResolvedValue({
      ok: false,
      reason: "The destination no longer exists.",
      code: "destinationGone",
    })

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.createImportRowParser).not.toHaveBeenCalled()
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorMessage: "The destination no longer exists.",
        resultSummary: {
          countsByReason: {},
          failureCode: "destinationGone",
        },
      }),
    )
  })

  test("a batch that throws (the destination was disconnected) fails the import with the counters so far", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH + 5))
    mocks.processConversionEventImportBatch
      .mockResolvedValueOnce(
        outcomesFor(new Array<string>(BATCH).fill("offline")),
      )
      .mockRejectedValueOnce(new Error("Conversions API is not connected"))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorMessage: "Conversions API is not connected",
        counters: { processed: BATCH + 5, success: BATCH, failed: 0 },
      }),
    )
  })

  test("a preparation that throws fails the import through the conditional write, with the generic failure code", async () => {
    mocks.prepareConversionEventImport.mockRejectedValue(new Error("db down"))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorMessage: "db down",
        resultSummary: { countsByReason: {}, failureCode: "importFailed" },
      }),
    )
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  test("a cancel stops a file whose rows never fill a batch, at the progress flush", async () => {
    // Every row is unreadable, so no batch ever fills: only the flush point can notice.
    mocks.createImportRowParser.mockImplementation(() =>
      Readable.from(
        Array.from({ length: 1200 }, () => ({
          Time: "",
          Email: "a@example.com",
        })),
      ),
    )
    mocks.isRunStopRequested.mockResolvedValue(true)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "cancelled",
        counters: { processed: 500, success: 0, failed: 500 },
      }),
    )
  })

  test("a stop seen at a progress flush stores no row read after it", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(700))
    mocks.isRunStopRequested.mockResolvedValue(true)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.processConversionEventImportBatch).not.toHaveBeenCalled()
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "cancelled",
        counters: { processed: 0, success: 0, failed: 0 },
      }),
    )
  })

  test("a congested send queue requeues the import: no terminal state, the batch is not counted", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH * 2))
    mocks.processConversionEventImportBatch
      .mockResolvedValueOnce(
        outcomesFor(new Array<string>(BATCH).fill("offline")),
      )
      .mockRejectedValueOnce(new CongestedError())

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.requeueCongested).toHaveBeenCalledExactlyOnceWith({
      importId: "import-1",
      claimToken: CLAIM,
    })
    expect(mocks.finalizeProcessing).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  test("a terminal import is never rewritten: a refused finalize writes nothing else", async () => {
    mocks.finalizeProcessing.mockResolvedValue(false)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledTimes(1)
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  test("an XLSX file is parsed with the format's own row and size caps", async () => {
    await runImportPipeline(
      importRow({
        format: "xlsx",
        file: { path: "imports/sales.xlsx" } as ImportRow["file"],
      }),
      conversionEventsImportHandler,
      CLAIM,
    )

    expect(mocks.createImportRowParser).toHaveBeenCalledWith(
      "xlsx",
      expect.anything(),
      {
        maxRows: 20_000,
        maxCompressedBytes: 10 * 1024 * 1024,
        maxUncompressedBytes: 40 * 1024 * 1024,
      },
    )
  })
})

describe("a file over the row cap", () => {
  const CSV_MAX_ROWS = 100_000

  test("fails with the importTooManyRows code and the limit, keeps what it processed and stores nothing past the cap", async () => {
    mocks.createImportRowParser.mockImplementation(() =>
      rowsOf(CSV_MAX_ROWS + 1),
    )

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    const stored = mocks.processConversionEventImportBatch.mock.calls
      .map((call) => (call[1] as unknown[]).length)
      .reduce((total, size) => total + size, 0)
    expect(stored).toBe(CSV_MAX_ROWS)
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining(String(CSV_MAX_ROWS)),
        counters: expect.objectContaining({ processed: CSV_MAX_ROWS }),
        resultSummary: expect.objectContaining({
          failureCode: "importTooManyRows",
        }),
      }),
    )
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  test("with invalid rows early, every valid row before the cap is still processed (success + failed equals the cap)", async () => {
    const invalidRows = 7
    mocks.createImportRowParser.mockImplementation(() =>
      Readable.from(
        Array.from({ length: CSV_MAX_ROWS + 1 }, (_, index) =>
          index < invalidRows
            ? { Time: "yesterday", Email: "a@example.com" }
            : {
                Time: "2026-11-20 10:00",
                Email: `c${index}@example.com`,
                Event: "purchase",
              },
        ),
      ),
    )

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    const stored = mocks.processConversionEventImportBatch.mock.calls
      .map((call) => (call[1] as unknown[]).length)
      .reduce((total, size) => total + size, 0)
    expect(stored).toBe(CSV_MAX_ROWS - invalidRows)
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining(String(CSV_MAX_ROWS)),
        counters: {
          processed: CSV_MAX_ROWS,
          success: CSV_MAX_ROWS - invalidRows,
          failed: invalidRows,
        },
        resultSummary: expect.objectContaining({
          failureCode: "importTooManyRows",
        }),
      }),
    )
  })

  test("an XLSX the parser refuses for its row count (wrapped as Invalid XLSX file) is the same limit outcome, not a generic failure", async () => {
    const { XlsxLimitError } = await import("@chatbotx.io/imports/parsers")
    mocks.createImportRowParser.mockImplementation(() =>
      (async function* () {
        yield* []
        throw new Error("Invalid XLSX file: too many rows", {
          cause: new XlsxLimitError("rows", "too many rows"),
        })
      })(),
    )

    await runImportPipeline(
      importRow({
        format: "xlsx",
        file: { path: "imports/sales.xlsx" } as ImportRow["file"],
      }),
      conversionEventsImportHandler,
      CLAIM,
    )

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        resultSummary: expect.objectContaining({
          failureCode: "importTooManyRows",
        }),
      }),
    )
  })

  test("a file exactly at the cap completes normally", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(CSV_MAX_ROWS))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed" }),
    )
  })
})

describe("a run fences every write by its claim", () => {
  test("the claim, the preparation, the stop check and the terminal write all carry the run's token", async () => {
    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.claimConversionEventsRun).toHaveBeenCalledWith(
      expect.objectContaining({ importId: "import-1", claimToken: CLAIM }),
    )
    expect(mocks.prepareConversionEventImport).toHaveBeenCalledWith(
      expect.objectContaining({ claimToken: CLAIM }),
    )
    expect(mocks.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ claimToken: CLAIM }),
    )
  })

  test("the stop check names the run, so a takeover stops the old one", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.isRunStopRequested).toHaveBeenCalledWith({
      importId: "import-1",
      claimToken: CLAIM,
    })
  })

  test("the progress flush is fenced by the token", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH))

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.flushProgress).toHaveBeenCalledWith(
      expect.objectContaining({ importId: "import-1", claimToken: CLAIM }),
    )
  })

  test("a batch refused because the import is another run's stops the run and writes nothing more: no terminal state, no failure", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH * 2))
    mocks.processConversionEventImportBatch.mockRejectedValue(
      new RunLostError(),
    )

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.processConversionEventImportBatch).toHaveBeenCalledTimes(1)
    expect(mocks.finalizeProcessing).not.toHaveBeenCalled()
    expect(mocks.requeueCongested).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.fail).not.toHaveBeenCalled()
  })

  test("a terminal write refused because another run took over is reported, not retried", async () => {
    mocks.finalizeProcessing.mockResolvedValue(false)

    await runImportPipeline(importRow(), conversionEventsImportHandler, CLAIM)

    expect(mocks.finalizeProcessing).toHaveBeenCalledTimes(1)
    expect(mocks.fail).not.toHaveBeenCalled()
  })
})

describe("the other import types are unchanged", () => {
  const plain: ImportTypeHandler<
    Record<string, never>,
    Record<string, never>,
    { n: number }
  > = {
    type: "coupons",
    parseMeta: () => ({}),
    prepare: async () => ({ ok: true, deps: {} }),
    processRow: () => ({ n: 1 }),
    processBatch: async (_deps, rows) => ({ success: rows.length, failed: 0 }),
  }

  test("a handler without the opt-in hooks marks processing, never claims, and completes through the service", async () => {
    mocks.createImportRowParser.mockImplementation(() => rowsOf(BATCH + 1))

    await runImportPipeline(importRow({ type: "coupons" }), plain, CLAIM)

    expect(mocks.markProcessing).toHaveBeenCalledWith("import-1")
    expect(mocks.claimConversionEventsRun).not.toHaveBeenCalled()
    // Only a type that owns its runs fences the progress flush.
    expect(mocks.flushProgress).not.toHaveBeenCalledWith(
      expect.objectContaining({ claimToken: expect.anything() }),
    )
    expect(mocks.isRunStopRequested).not.toHaveBeenCalled()
    expect(mocks.finalizeProcessing).not.toHaveBeenCalled()
    expect(mocks.complete).toHaveBeenCalledWith({
      importId: "import-1",
      counters: { processed: BATCH + 1, success: BATCH + 1, failed: 0 },
      errorSample: [],
    })
  })
})
