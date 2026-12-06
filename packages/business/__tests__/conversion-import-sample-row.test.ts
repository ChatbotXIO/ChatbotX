// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  peekRows: vi.fn(),
  findWorkspace: vi.fn(),
  selectDestination: vi.fn(),
  prepareRow: vi.fn(),
  prepareRows: vi.fn(),
  post: vi.fn(),
  createTestPoster: vi.fn(),
}))

class ProviderException extends Error {}

vi.mock("../src/import/peek-headers", () => ({
  peekImportRows: mocks.peekRows,
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/meta-conversions/destination", () => ({
  selectConnectedDestination: mocks.selectDestination,
}))
vi.mock("../src/meta-conversions/conversion-event-import", () => ({
  // The batch is answered row by row from `prepareRow`, so each case scripts one row's outcome.
  prepareConversionImportRows: async (
    context: unknown,
    rows: readonly unknown[],
  ) => {
    mocks.prepareRows(context, rows)
    return await Promise.all(rows.map((row) => mocks.prepareRow(context, row)))
  },
}))
vi.mock("../src/meta-conversions/default-currency", () => ({
  createStoreCurrencyReader: () => async () => "USD",
}))
vi.mock("../src/meta-conversions/offline-event", () => ({
  createTestPoster: mocks.createTestPoster,
  isProviderException: (error: unknown) => error instanceof ProviderException,
}))

const { CONVERSION_IMPORT_SAMPLE_SCAN_ROWS } = await import(
  "@chatbotx.io/utils/meta-capi"
)
const { sendConversionImportSampleRow } = await import(
  "../src/meta-conversions/conversion-import-sample-row"
)

const settings = {
  columnMap: { psid: "PSID", eventTime: "Time", eventName: "Event" },
  allowDuplicates: false,
}
const input = {
  workspaceId: "ws",
  fileId: "f1",
  testEventCode: "TEST123",
  settings,
}
const destination = { destinationKey: "meta:messenger:1" }
const goodRow = { PSID: "123", Time: "2026-12-01 10:00", Event: "purchase" }
const badRow = { PSID: "", Time: "x", Event: "e" }
const prepared = (matchedAs: "chat" | "inStore") => ({
  ok: true as const,
  prepared: {
    row: { rowNumber: 2, occurredAt: new Date("2026-12-01T10:00:00Z") },
    eventName: "Purchase",
    sourceKey: "ext:page:E1",
    customer: { matchedAs },
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findWorkspace.mockResolvedValue({
    timezone: "UTC",
    targetCountry: "VN",
    orderEventDedup: "perSource",
    capiLimitedDataUse: false,
  })
  mocks.selectDestination.mockResolvedValue(destination)
  mocks.peekRows.mockResolvedValue([goodRow])
  mocks.prepareRow.mockResolvedValue(prepared("chat"))
  mocks.createTestPoster.mockResolvedValue(mocks.post)
  mocks.post.mockResolvedValue(undefined)
})

describe("sendConversionImportSampleRow", () => {
  test("posts the first row through the import's own reading and matching, and says how it matched", async () => {
    const result = await sendConversionImportSampleRow(input)

    expect(result).toEqual({
      rowNumber: 2,
      matchedAs: "chat",
      event: "Purchase",
      sent: true,
    })
    expect(mocks.peekRows).toHaveBeenCalledWith(
      { workspaceId: "ws", fileId: "f1", type: "conversionEvents" },
      CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
    )
    expect(mocks.prepareRow).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws",
        settings: expect.objectContaining({ dryRun: true }),
      }),
      expect.objectContaining({ rowNumber: 2, psid: "123" }),
    )
    expect(mocks.createTestPoster).toHaveBeenCalledWith(
      expect.objectContaining({ testEventCode: "TEST123", workspaceId: "ws" }),
    )
    expect(mocks.post).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "Purchase",
        eventId: "ext:page:E1",
      }),
    )
  })

  test("an in-store row is reported as such", async () => {
    mocks.prepareRow.mockResolvedValue(prepared("inStore"))

    await expect(sendConversionImportSampleRow(input)).resolves.toMatchObject({
      matchedAs: "inStore",
    })
  })

  test("a test code Events Manager would not show is refused before anything is read", async () => {
    await expect(
      sendConversionImportSampleRow({ ...input, testEventCode: "bad code!" }),
    ).rejects.toMatchObject({ code: "testEventCodeInvalid" })
    expect(mocks.peekRows).not.toHaveBeenCalled()
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("a mapping with no customer, time or event column is refused like the import's start", async () => {
    await expect(
      sendConversionImportSampleRow({
        ...input,
        settings: { ...settings, columnMap: { psid: "PSID" } },
      }),
    ).rejects.toMatchObject({ code: "conversionImportColumnMapInvalid" })
    expect(mocks.peekRows).not.toHaveBeenCalled()
  })

  test("a file with a header and no data row has nothing to test", async () => {
    mocks.peekRows.mockResolvedValue([])

    await expect(sendConversionImportSampleRow(input)).rejects.toMatchObject({
      code: "conversionImportFileHasNoRows",
    })
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("a row the file reader refuses carries its outcome and stable code, and nothing is posted", async () => {
    mocks.peekRows.mockResolvedValue([badRow])

    await expect(sendConversionImportSampleRow(input)).rejects.toMatchObject({
      code: "conversionImportSampleRowRefused",
      data: { reason: "identityNotFound", rowCode: "rowNoCustomer" },
    })
    expect(mocks.prepareRow).not.toHaveBeenCalled()
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("a row the import would refuse is refused here with the same code", async () => {
    mocks.prepareRow.mockResolvedValue({
      ok: false,
      reason: "expired",
      error: { code: "eventTooOld", message: "too old" },
    })

    await expect(sendConversionImportSampleRow(input)).rejects.toMatchObject({
      code: "conversionImportSampleRowRefused",
      data: { reason: "expired", rowCode: "eventTooOld" },
    })
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("Meta's own rejection is the test-send failure, any other error is not hidden", async () => {
    mocks.post.mockRejectedValueOnce(new ProviderException("Invalid token"))
    await expect(sendConversionImportSampleRow(input)).rejects.toMatchObject({
      code: "testEventFailed",
      message: "Invalid token",
    })

    mocks.post.mockRejectedValueOnce(new Error("db down"))
    await expect(sendConversionImportSampleRow(input)).rejects.toThrow(
      "db down",
    )
  })

  test("times without an offset are read in the given zone, else the workspace's", async () => {
    await sendConversionImportSampleRow({
      ...input,
      settings: { ...settings, timezone: "Asia/Ho_Chi_Minh" },
    })

    const row = mocks.prepareRow.mock.calls[0]?.[1]
    expect(row.occurredAt.toISOString()).toBe("2026-12-01T03:00:00.000Z")
  })

  test("a mapping with a time zone that does not exist is refused like the import's start", async () => {
    await expect(
      sendConversionImportSampleRow({
        ...input,
        settings: { ...settings, timezone: "Mars/Olympus" },
      }),
    ).rejects.toMatchObject({ code: "conversionImportTimezoneInvalid" })
    expect(mocks.peekRows).not.toHaveBeenCalled()
  })

  test("without a row number it sends the first of the scanned rows that passes", async () => {
    mocks.peekRows.mockResolvedValue([badRow, goodRow, goodRow])
    mocks.prepareRow.mockResolvedValue({
      ...prepared("chat"),
      prepared: {
        ...prepared("chat").prepared,
        row: { rowNumber: 3, occurredAt: new Date("2026-12-01T10:00:00Z") },
      },
    })

    const result = await sendConversionImportSampleRow(input)

    expect(result.rowNumber).toBe(3)
    // Row 2 failed on reading, so only the readable rows reach the import's matching, in one batch.
    expect(mocks.prepareRows).toHaveBeenCalledTimes(1)
    expect(mocks.prepareRows.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ rowNumber: 3 }),
      expect.objectContaining({ rowNumber: 4 }),
    ])
    expect(mocks.post).toHaveBeenCalledTimes(1)
  })

  test("a row the import's matching refuses is skipped for the next one", async () => {
    mocks.peekRows.mockResolvedValue([goodRow, goodRow])
    mocks.prepareRow
      .mockResolvedValueOnce({
        ok: false,
        reason: "expired",
        error: { code: "eventTooOld", message: "too old" },
      })
      .mockResolvedValueOnce(prepared("chat"))

    await expect(sendConversionImportSampleRow(input)).resolves.toMatchObject({
      sent: true,
    })
    expect(mocks.prepareRow).toHaveBeenCalledTimes(2)
  })

  test("when none of the scanned rows passes, the first row's refusal is reported", async () => {
    mocks.peekRows.mockResolvedValue([badRow, goodRow])
    mocks.prepareRow.mockResolvedValue({
      ok: false,
      reason: "expired",
      error: { code: "eventTooOld", message: "too old" },
    })

    await expect(sendConversionImportSampleRow(input)).rejects.toMatchObject({
      code: "conversionImportSampleRowRefused",
      data: { reason: "identityNotFound", rowCode: "rowNoCustomer" },
    })
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("an explicit row number sends exactly that row, without trying the others", async () => {
    mocks.peekRows.mockResolvedValue([badRow, goodRow])
    mocks.prepareRow.mockResolvedValue(prepared("chat"))

    await sendConversionImportSampleRow({ ...input, rowNumber: 3 })

    expect(mocks.peekRows).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "f1" }),
      2,
    )
    expect(mocks.prepareRow).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ rowNumber: 3, psid: "123" }),
    )
  })

  test("an explicit row past the end of the file is not found, not an empty file", async () => {
    mocks.peekRows.mockResolvedValue([goodRow])

    await expect(
      sendConversionImportSampleRow({ ...input, rowNumber: 5 }),
    ).rejects.toMatchObject({ code: "conversionImportSampleRowNotFound" })
    expect(mocks.prepareRows).not.toHaveBeenCalled()
    expect(mocks.post).not.toHaveBeenCalled()
  })

  test("an explicit row of a file with no data row at all still has nothing to test", async () => {
    mocks.peekRows.mockResolvedValue([])

    await expect(
      sendConversionImportSampleRow({ ...input, rowNumber: 5 }),
    ).rejects.toMatchObject({ code: "conversionImportFileHasNoRows" })
  })

  test("a scan of 20 rows matches them in one batch and still sends exactly once", async () => {
    mocks.peekRows.mockResolvedValue(
      Array.from({ length: CONVERSION_IMPORT_SAMPLE_SCAN_ROWS }, () => goodRow),
    )

    await sendConversionImportSampleRow(input)

    expect(mocks.prepareRows).toHaveBeenCalledTimes(1)
    expect(mocks.prepareRows.mock.calls[0]?.[1]).toHaveLength(
      CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
    )
    expect(mocks.createTestPoster).toHaveBeenCalledTimes(1)
    expect(mocks.post).toHaveBeenCalledTimes(1)
  })
})
