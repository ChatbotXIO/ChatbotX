// @vitest-environment node

import { readdirSync } from "node:fs"
import { join } from "node:path"
import { Readable } from "node:stream"
import { conversionEventImportFields } from "@chatbotx.io/database/partials"
import {
  getImportEntry,
  matchConversionEventImportHeaders,
  resolveImportFormatLimits,
  toXlsxLimits,
} from "@chatbotx.io/imports"
import { readXlsxHeaders } from "@chatbotx.io/imports/parsers"
import { describe, expect, test, vi } from "vitest"

const MESSAGES_DIR = join(import.meta.dirname, "../messages")
const JSON_FILE = /\.json$/

type Template = Record<string, string>

const loadTemplate = async (locale: string): Promise<Template> => {
  const { default: messages } = (await import(
    `../messages/${locale}.json`
  )) as {
    default: { conversionImport: { template: Template } }
  }
  return messages.conversionImport.template
}

vi.mock("next-intl/server", () => ({
  getTranslations: async ({ locale }: { locale: string }) => {
    const template = await loadTemplate(locale)
    return (key: string) => template[key] ?? key
  },
}))

const locales = readdirSync(MESSAGES_DIR)
  .filter((file) => JSON_FILE.test(file))
  .map((file) => file.replace(JSON_FILE, ""))

const { buildConversionEventImportTemplate } = await import(
  "@/features/conversions/lib/import-template"
)

describe("conversion import template headers", () => {
  test.each(
    locales,
  )("%s: every header is recognised, so the file imports with no columnMap", async (locale) => {
    const template = await loadTemplate(locale)
    const labels = Object.fromEntries(
      conversionEventImportFields.options.map((field) => [
        field,
        template[field],
      ]),
    )

    expect(matchConversionEventImportHeaders(Object.values(labels))).toEqual(
      labels,
    )
  })

  test.each([
    "en",
    "vi",
    "ja",
    "ar",
  ] as const)("the %s workbook's header row round-trips through the matcher", async (locale) => {
    const { config } = getImportEntry("conversionEvents")
    const headers = await readXlsxHeaders(
      Readable.from(await buildConversionEventImportTemplate(locale)),
      toXlsxLimits(resolveImportFormatLimits(config, "xlsx")),
    )

    expect(
      Object.keys(matchConversionEventImportHeaders(headers)).sort(),
    ).toEqual([...conversionEventImportFields.options].sort())
  })
})
