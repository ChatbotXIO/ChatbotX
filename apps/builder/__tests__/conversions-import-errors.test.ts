import { conversionImportRowCodes } from "@chatbotx.io/business/meta-conversions/import-error-table"
import { beforeEach, describe, expect, test, vi } from "vitest"
import en from "../messages/en.json"

const mocks = vi.hoisted(() => ({ download: vi.fn() }))

vi.mock("@/features/conversions/lib/download-file", () => ({
  downloadTextFile: mocks.download,
}))

const { csvCell, downloadErrorSample } = await import(
  "@/features/conversions/lib/import-errors-file"
)
const { importErrorCodeKey, importErrorText } = await import(
  "@/features/conversions/lib/import-error-text"
)
const { importFailureKey } = await import(
  "@/features/conversions/lib/import-failure"
)
const { importRefusalMessageKey, importRefusalOf, importRefusals } =
  await import("@/features/conversions/lib/import-refusal")
const { conversionEventImportFailureCodes } = await import(
  "@chatbotx.io/database/partials"
)

const lookup = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      en,
    )

const t = (key: string) => `t:${key}`

beforeEach(() => vi.clearAllMocks())

describe("import error text", () => {
  test("a code this build knows reads in the member's language, never as the server's English", () => {
    expect(
      importErrorText(t as never, { code: "rowNoCustomer", reason: "English" }),
    ).toBe("t:conversions.imports.errorCodes.rowNoCustomer")
  })

  test("a code a newer server added falls back to its English reason", () => {
    expect(
      importErrorText(t as never, { code: "rowNewThing", reason: "English" }),
    ).toBe("English")
    expect(importErrorText(t as never, { reason: "No code" })).toBe("No code")
  })

  test.each(
    conversionImportRowCodes.map((code) => [code]),
  )("the row code %s has an English sentence", (code) => {
    expect(typeof lookup(importErrorCodeKey(code))).toBe("string")
  })

  test.each(
    conversionEventImportFailureCodes.map((code) => [code]),
  )("the failure code %s has an English sentence", (code) => {
    expect(typeof lookup(importFailureKey[code])).toBe("string")
  })

  test.each(
    importRefusals.map((refusal) => [refusal]),
  )("the sample refusal %s has an English sentence", (refusal) => {
    expect(typeof lookup(importRefusalMessageKey[refusal])).toBe("string")
  })

  test("a refusal is found by the stable code the server answers with, any other code is not a refusal", () => {
    expect(importRefusalOf("conversionImportAlreadyRunning")).toBe(
      "alreadyRunning",
    )
    expect(importRefusalOf("tooManyRequests")).toBe("rateLimited")
    expect(importRefusalOf("systemError")).toBeNull()
  })
})

describe("the failed-rows file", () => {
  test.each([
    ["=HYPERLINK(1)", `"'=HYPERLINK(1)"`],
    ["+1", `"'+1"`],
    ["-2", `"'-2"`],
    ["@cmd", `"'@cmd"`],
    ["\tcell", `"'\tcell"`],
    ["plain", `"plain"`],
    ['say "hi"', `"say ""hi"""`],
  ])("a cell %j is written as %s", (cell, expected) => {
    expect(csvCell(cell)).toBe(expected)
  })

  test("it opens as UTF-8, names the code beside the reason in the member's language, and is safe to open", () => {
    downloadErrorSample(
      "sales.csv",
      [
        { row: 2, code: "rowNoCustomer", reason: "English" },
        { reason: "=cmd|' /C calc'!A0" },
      ],
      (error) => (error.code ? "Không có khách" : error.reason),
    )

    expect(mocks.download).toHaveBeenCalledWith({
      fileName: "sales-errors.csv",
      mimeType: "text/csv;charset=utf-8",
      content: [
        "﻿row,code,reason",
        `2,"rowNoCustomer","Không có khách"`,
        `,"","'=cmd|' /C calc'!A0"`,
        "",
      ].join("\n"),
    })
  })
})
