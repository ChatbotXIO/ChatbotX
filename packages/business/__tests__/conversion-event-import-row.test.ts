import { Readable } from "node:stream"
import { createConversionEventImportTemplate } from "@chatbotx.io/imports"
import { createImportRowParser } from "@chatbotx.io/imports/parsers"
import { describe, expect, test } from "vitest"
import {
  extractConversionEventRow,
  parseEventTime,
} from "../src/meta-conversions/conversion-event-import-row"

const columnMap = {
  eventId: "Event ID",
  eventName: "Event",
  eventTime: "Time",
  psid: "PSID",
  phone: "Phone",
  email: "Email",
  orderId: "Order",
  value: "Value",
  currency: "Currency",
}
const headers = Object.values(columnMap)

const collect = async (
  rows: AsyncIterable<Record<string, unknown>>,
): Promise<Record<string, unknown>[]> => {
  const result: Record<string, unknown>[] = []
  for await (const row of rows) {
    result.push(row)
  }
  return result
}

const read = async (
  rows: AsyncIterable<Record<string, unknown>>,
  timezone = "UTC",
) =>
  (await collect(rows)).map((raw, index) =>
    extractConversionEventRow(raw, columnMap, {
      rowNumber: index + 2,
      timezone,
    }),
  )

describe("CSV and XLSX parity", () => {
  const dataRows = [
    [
      "e-1",
      "Purchase",
      "2026-11-20 14:30",
      "",
      "0901234567",
      "Ana@Example.com",
      "SO-1",
      "19.9",
      "usd",
    ],
    ["", "lead", "2026-11-21", "psid-7", "", "", "", "", ""],
  ]

  const csv = [headers.join(","), ...dataRows.map((row) => row.join(","))].join(
    "\n",
  )

  // The template writer is the repo's own XLSX producer: the same rows as the
  // CSV above, with the amount as a number cell.
  const xlsx = (): Promise<Buffer> =>
    createConversionEventImportTemplate({
      sheetName: "Events",
      labels: {
        eventId: columnMap.eventId,
        eventName: columnMap.eventName,
        eventTime: columnMap.eventTime,
        psid: columnMap.psid,
        phone: columnMap.phone,
        email: columnMap.email,
        orderId: columnMap.orderId,
        orderNumber: "Store order number",
        value: columnMap.value,
        currency: columnMap.currency,
      },
      examples: [
        {
          eventId: "e-1",
          eventName: "Purchase",
          eventTime: "2026-11-20 14:30",
          psid: "",
          phone: "0901234567",
          email: "Ana@Example.com",
          orderId: "SO-1",
          orderNumber: "",
          value: 19.9,
          currency: "usd",
        },
        {
          eventId: "",
          eventName: "lead",
          eventTime: "2026-11-21",
          psid: "psid-7",
          phone: "",
          email: "",
          orderId: "",
          orderNumber: "",
          value: "",
          currency: "",
        },
      ],
    })

  test("the same file as CSV or XLSX reads to the same events", async () => {
    const fromCsv = await read(
      createImportRowParser("csv", Readable.from([csv])),
      "Asia/Ho_Chi_Minh",
    )
    const fromXlsx = await read(
      createImportRowParser("xlsx", Readable.from([await xlsx()])),
      "Asia/Ho_Chi_Minh",
    )

    expect(fromXlsx).toEqual(fromCsv)
    expect(fromCsv[0]).toMatchObject({
      ok: true,
      row: {
        rowNumber: 2,
        eventId: "e-1",
        eventName: "Purchase",
        occurredAt: new Date("2026-11-20T07:30:00.000Z"),
        phone: "0901234567",
        email: "Ana@Example.com",
        orderId: "SO-1",
        value: "19.9",
        currency: "USD",
      },
    })
  })
})

describe("extractConversionEventRow", () => {
  const base = { Time: "2026-11-20 10:00", Email: "a@example.com" }

  test("a row with no customer column filled is identityNotFound", () => {
    expect(
      extractConversionEventRow({ Time: "2026-11-20" }, columnMap, {
        rowNumber: 2,
        timezone: "UTC",
      }),
    ).toMatchObject({
      ok: false,
      reason: "identityNotFound",
      code: "rowNoCustomer",
    })
  })

  test("every refusal carries a stable code the UI translates, next to the English reason the API keeps", () => {
    const refused = (raw: Record<string, unknown>) =>
      extractConversionEventRow(
        { Email: "a@example.com", ...raw },
        { ...columnMap, orderNumber: "Store order" },
        { rowNumber: 2, timezone: "UTC" },
      )

    expect(refused({ Time: "soon" })).toMatchObject({
      code: "rowEventTimeInvalid",
      error: expect.stringContaining("event time"),
    })
    expect(
      refused({ Time: "2026-11-20", "Store order": "INV-9" }),
    ).toMatchObject({ code: "rowOrderNumberInvalid" })
  })

  test.each([
    [""],
    ["yesterday"],
    ["2026-02-30"],
    ["20/11/2026"],
  ])("an unreadable event time %j is invalid", (time) => {
    expect(
      extractConversionEventRow({ ...base, Time: time }, columnMap, {
        rowNumber: 2,
        timezone: "UTC",
      }),
    ).toMatchObject({ ok: false, reason: "invalid" })
  })

  test.each([
    ["1,200.50", "1200.50"],
    ["  19.99 ", "19.99"],
    [12.5, "12.5"],
    ["12,50", "12,50"],
  ])("reads the amount %j as %j (an ambiguous comma is left for the validator)", (value, expected) => {
    const result = extractConversionEventRow(
      { ...base, Value: value },
      columnMap,
      { rowNumber: 2, timezone: "UTC" },
    )

    expect(result).toMatchObject({ ok: true, row: { value: expected } })
  })

  describe("Store order number", () => {
    const withOrderNumber = { ...columnMap, orderNumber: "Store order" }
    const extract = (cell: unknown) =>
      extractConversionEventRow(
        { ...base, "Store order": cell, Order: "SO-1" },
        withOrderNumber,
        { rowNumber: 2, timezone: "UTC" },
      )

    test.each([
      ["1042", 1042],
      [1042, 1042],
    ])("reads %j as order number %j and keeps the free-text order id", (cell, expected) => {
      expect(extract(cell)).toMatchObject({
        ok: true,
        row: { orderNumber: expected, orderId: "SO-1" },
      })
    })

    test.each([
      ["#1042", 1042],
      [" #7 ", 7],
    ])("accepts %j as copied from the Orders table", (cell, expected) => {
      expect(extract(cell)).toMatchObject({
        ok: true,
        row: { orderNumber: expected },
      })
    })

    test("an empty event time is allowed when the row names an order (the time comes from it)", () => {
      expect(
        extractConversionEventRow(
          { Email: "a@example.com", "Store order": "1042" },
          withOrderNumber,
          { rowNumber: 2, timezone: "UTC" },
        ),
      ).toMatchObject({
        ok: true,
        row: { orderNumber: 1042, occurredAt: undefined },
      })
    })

    test("an unreadable event time is still invalid with an order", () => {
      expect(
        extractConversionEventRow(
          { Email: "a@example.com", Time: "soon", "Store order": "1042" },
          withOrderNumber,
          { rowNumber: 2, timezone: "UTC" },
        ),
      ).toMatchObject({ ok: false, reason: "invalid" })
    })

    test("an empty cell leaves the row without an order number", () => {
      expect(extract("")).toMatchObject({
        ok: true,
        row: { orderNumber: undefined },
      })
    })

    test.each([
      ["INV-9"],
      ["12.5"],
      ["-3"],
    ])("%j is not a whole order number", (cell) => {
      expect(extract(cell)).toMatchObject({ ok: false, reason: "invalid" })
    })
  })

  test("a numeric id cell becomes its digits", () => {
    expect(
      extractConversionEventRow({ ...base, PSID: 123_456 }, columnMap, {
        rowNumber: 2,
        timezone: "UTC",
      }),
    ).toMatchObject({ ok: true, row: { psid: "123456" } })
  })
})

describe("parseEventTime", () => {
  test("a time without a zone is a wall clock in the import's timezone", () => {
    expect(parseEventTime("2026-11-20 14:30", "Asia/Ho_Chi_Minh")).toEqual(
      new Date("2026-11-20T07:30:00.000Z"),
    )
    expect(parseEventTime("2026-11-20", "UTC")).toEqual(
      new Date("2026-11-20T00:00:00.000Z"),
    )
  })

  test("an offset, an epoch in seconds and one in milliseconds are exact", () => {
    expect(parseEventTime("2026-11-20T14:30:00+07:00", "UTC")).toEqual(
      new Date("2026-11-20T07:30:00.000Z"),
    )
    expect(parseEventTime("1792492200", "UTC")).toEqual(
      new Date(1_792_492_200_000),
    )
    expect(parseEventTime("1792492200000", "UTC")).toEqual(
      new Date(1_792_492_200_000),
    )
  })

  test("a workbook date is a wall clock read from its UTC components", () => {
    expect(
      parseEventTime(new Date("2026-11-20T14:30:00.000Z"), "Asia/Ho_Chi_Minh"),
    ).toEqual(new Date("2026-11-20T07:30:00.000Z"))
  })

  test("an unknown timezone is never replaced by UTC: the time is unreadable", () => {
    expect(parseEventTime("2026-11-20 14:30", "Not/AZone")).toBeNull()
  })
})

describe("event and order ids", () => {
  const extract = (cells: Record<string, string>) =>
    extractConversionEventRow(
      { Time: "2026-11-20 10:00", Email: "a@b.co", ...cells },
      columnMap,
      { rowNumber: 2, timezone: "UTC" },
    )
  const shared = "x".repeat(200)

  test("ids that share their first 200 characters stay different", () => {
    const first = extract({ "Event ID": `${shared}A`, Order: `${shared}A` })
    const second = extract({ "Event ID": `${shared}B`, Order: `${shared}B` })

    expect(first).toMatchObject({
      ok: true,
      row: { eventId: `${shared}A`, orderId: `${shared}A` },
    })
    expect(second).toMatchObject({
      ok: true,
      row: { eventId: `${shared}B`, orderId: `${shared}B` },
    })
  })

  test.each([
    "Event ID",
    "Order",
  ])("a %s past the cap is refused, never shortened", (column) => {
    expect(extract({ [column]: "y".repeat(1001) })).toMatchObject({
      ok: false,
      code: "rowIdTooLong",
      reason: "invalid",
    })
  })
})
