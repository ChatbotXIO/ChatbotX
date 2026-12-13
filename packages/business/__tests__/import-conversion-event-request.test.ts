import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveColumnMap: vi.fn(),
  startConversionEventImport: vi.fn(),
  sendSampleRow: vi.fn(),
}))

vi.mock("../src/import/column-map", () => ({
  resolveConversionEventImportColumnMap: mocks.resolveColumnMap,
}))
vi.mock("../src/import/service", () => ({
  importService: {
    startConversionEventImport: mocks.startConversionEventImport,
  },
}))
vi.mock("../src/meta-conversions/conversion-import-sample-row", () => ({
  sendConversionImportSampleRow: mocks.sendSampleRow,
}))

const {
  startConversionEventImportFromRequest,
  sendConversionImportSampleRowFromRequest,
} = await import("../src/import/conversion-event-import-request")

beforeEach(() => {
  vi.resetAllMocks()
  mocks.resolveColumnMap.mockResolvedValue({ email: "Email" })
})

describe("starting an import from a request", () => {
  test("maps the friendly fields onto the import settings and resolves the column map", async () => {
    mocks.startConversionEventImport.mockResolvedValue({ importId: "55" })

    const result = await startConversionEventImportFromRequest({
      workspaceId: "1",
      userId: null,
      request: {
        fileId: "9",
        destinationKey: "meta:messenger:3",
        event: "purchase",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        dryRun: true,
      },
    })

    expect(result).toEqual({ importId: "55" })
    expect(mocks.resolveColumnMap).toHaveBeenCalledWith({
      workspaceId: "1",
      fileId: "9",
      columnMap: undefined,
    })
    expect(mocks.startConversionEventImport).toHaveBeenCalledWith({
      workspaceId: "1",
      userId: null,
      fileId: "9",
      destinationKey: "meta:messenger:3",
      meta: {
        columnMap: { email: "Email" },
        defaultEventName: "purchase",
        defaultCurrency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        allowDuplicates: false,
        dryRun: true,
      },
    })
  })

  test("a minimal request is a real import that refuses duplicates", async () => {
    mocks.startConversionEventImport.mockResolvedValue({ importId: "56" })

    await startConversionEventImportFromRequest({
      workspaceId: "1",
      userId: "u1",
      request: { fileId: "9" },
    })

    expect(mocks.startConversionEventImport).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationKey: undefined,
        meta: expect.objectContaining({
          allowDuplicates: false,
          dryRun: false,
        }),
      }),
    )
  })
})

describe("matching contacts by email or phone", () => {
  test("a request that turns it off stores it in the import's settings", async () => {
    mocks.startConversionEventImport.mockResolvedValue({ importId: "57" })

    await startConversionEventImportFromRequest({
      workspaceId: "1",
      userId: "u1",
      request: { fileId: "9", matchContactsByEmailOrPhone: false },
    })

    expect(mocks.startConversionEventImport).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ matchContactsByEmailOrPhone: false }),
      }),
    )
  })

  test("a request that turns it off reaches the sample row's settings", async () => {
    mocks.sendSampleRow.mockResolvedValue({ rowNumber: 2, sent: true })

    await sendConversionImportSampleRowFromRequest({
      workspaceId: "1",
      request: {
        fileId: "9",
        testEventCode: "TEST123",
        matchContactsByEmailOrPhone: false,
      },
    })

    expect(mocks.sendSampleRow).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          matchContactsByEmailOrPhone: false,
        }),
      }),
    )
  })
})

describe("testing a sample row from a request", () => {
  test("posts the row with the import's own settings, resolved like a real import's", async () => {
    mocks.sendSampleRow.mockResolvedValue({ rowNumber: 2, sent: true })

    await sendConversionImportSampleRowFromRequest({
      workspaceId: "1",
      request: {
        fileId: "9",
        destinationKey: "meta:messenger:3",
        event: "purchase",
        currency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        allowDuplicates: true,
        rowNumber: 4,
        testEventCode: "TEST123",
      },
    })

    expect(mocks.sendSampleRow).toHaveBeenCalledWith({
      workspaceId: "1",
      fileId: "9",
      destinationKey: "meta:messenger:3",
      rowNumber: 4,
      testEventCode: "TEST123",
      settings: {
        columnMap: { email: "Email" },
        defaultEventName: "purchase",
        defaultCurrency: "USD",
        timezone: "Asia/Ho_Chi_Minh",
        allowDuplicates: true,
      },
    })
    expect(mocks.startConversionEventImport).not.toHaveBeenCalled()
  })
})
