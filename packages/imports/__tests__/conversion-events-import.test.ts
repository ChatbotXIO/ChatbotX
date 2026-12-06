import { Readable } from "node:stream"
import ExcelJS from "exceljs"
import { describe, expect, test } from "vitest"
import {
  CONVERSION_EVENT_IMPORT_LIMITS,
  getImportEntry,
  matchConversionEventImportHeaders,
  resolveImportFormatLimits,
  toXlsxLimits,
} from "../src"
import { createImportRowParser } from "../src/parsers"

const config = getImportEntry("conversionEvents").config

const collect = async (
  rows: AsyncIterable<Record<string, unknown>>,
): Promise<Record<string, unknown>[]> => {
  const result: Record<string, unknown>[] = []
  for await (const row of rows) {
    result.push(row)
  }
  return result
}

const workbookOf = async (rowCount: number): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Events")
  sheet.addRow(["Event", "Email"])
  for (let index = 0; index < rowCount; index++) {
    sheet.addRow(["Purchase", `buyer${index}@example.com`])
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe("conversion event import limits", () => {
  test("the registry takes both formats' caps from the shared constants", () => {
    expect(resolveImportFormatLimits(config, "csv")).toEqual(
      CONVERSION_EVENT_IMPORT_LIMITS.csv,
    )
    expect(resolveImportFormatLimits(config, "xlsx")).toEqual(
      CONVERSION_EVENT_IMPORT_LIMITS.xlsx,
    )
  })

  test("an XLSX workbook is read up to its row cap and refused one row past it", async () => {
    const { maxRows } = CONVERSION_EVENT_IMPORT_LIMITS.xlsx
    const limits = {
      maxRows,
      maxCompressedBytes:
        CONVERSION_EVENT_IMPORT_LIMITS.xlsx.maxFileSizeMB * 1024 * 1024,
    }

    const atCap = await collect(
      createImportRowParser(
        "xlsx",
        Readable.from([await workbookOf(maxRows)]),
        limits,
      ),
    )
    expect(atCap).toHaveLength(maxRows)

    await expect(
      collect(
        createImportRowParser(
          "xlsx",
          Readable.from([await workbookOf(maxRows + 1)]),
          limits,
        ),
      ),
    ).rejects.toThrow(`XLSX row limit exceeded (${maxRows})`)
  }, 60_000)

  test("a workbook that is small zipped but expands past the budget is refused before it is loaded", async () => {
    const limits = {
      ...toXlsxLimits(resolveImportFormatLimits(config, "xlsx")),
      // 3 rows are far under the row cap: only the expanded size can refuse this.
      maxUncompressedBytes: 500,
    }

    await expect(
      collect(
        createImportRowParser(
          "xlsx",
          Readable.from([await workbookOf(3)]),
          limits,
        ),
      ),
    ).rejects.toThrow("XLSX uncompressed size limit exceeded")
  })

  test("the expanded-size budget comes with the format's caps; contacts and products have none", () => {
    expect(toXlsxLimits(resolveImportFormatLimits(config, "xlsx"))).toEqual({
      maxRows: 20_000,
      maxCompressedBytes: 10 * 1024 * 1024,
      maxUncompressedBytes: 40 * 1024 * 1024,
    })
    expect(
      toXlsxLimits(
        resolveImportFormatLimits(getImportEntry("products").config, "xlsx"),
      ).maxUncompressedBytes,
    ).toBeUndefined()
  })

  test("a type without per-format caps keeps its type-wide ones", () => {
    const products = getImportEntry("products").config

    expect(resolveImportFormatLimits(products, "xlsx")).toEqual({
      maxFileSizeMB: products.maxFileSizeMB,
      maxRows: products.maxRows,
    })
  })

  test("the legacy XLSX cap still applies when no limits are passed", async () => {
    await expect(
      collect(
        createImportRowParser(
          "xlsx",
          Readable.from([await workbookOf(10_001)]),
        ),
      ),
    ).rejects.toThrow("XLSX row limit exceeded (10000)")
  }, 60_000)
})

describe("conversion event import headers", () => {
  test("guesses each column by its header name, a column feeding one field only", () => {
    expect(
      matchConversionEventImportHeaders([
        "Event ID",
        "Event Name",
        "Event time",
        "PSID",
        "Phone number",
        "E-mail",
        "Order ID",
        "Total",
        "Currency",
      ]),
    ).toEqual({
      eventId: "Event ID",
      eventName: "Event Name",
      eventTime: "Event time",
      psid: "PSID",
      phone: "Phone number",
      email: "E-mail",
      orderId: "Order ID",
      value: "Total",
      currency: "Currency",
    })
  })

  test("a free-text order number column stays the order id; only an explicit store order number column is the order number", () => {
    expect(
      matchConversionEventImportHeaders(["Order Number", "Email"]),
    ).toEqual({ orderId: "Order Number", email: "Email" })
    expect(
      matchConversionEventImportHeaders(["Order Number", "Store order number"]),
    ).toEqual({
      orderId: "Order Number",
      orderNumber: "Store order number",
    })
  })

  test("leaves an unknown header unmapped", () => {
    expect(matchConversionEventImportHeaders(["Colour"])).toEqual({})
  })
})
