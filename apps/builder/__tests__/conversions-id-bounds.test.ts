// @vitest-environment node
import { describe, expect, test } from "vitest"
import { adsConversionRuleIdParams } from "@/features/ads/schema/public"
import {
  conversionEventImportIdParams,
  startConversionEventImportRequest,
} from "@/features/conversions/schema/import"

const MAX_ID = "922337203685477580"
const TOO_LONG = "9223372036854775807"

describe("ids of the Conversions routes that reach a bigint column", () => {
  test.each([
    [
      "an import id",
      (id: string) => conversionEventImportIdParams.safeParse({ id }),
    ],
    ["a rule id", (id: string) => adsConversionRuleIdParams.safeParse({ id })],
    [
      "an import file id",
      (fileId: string) =>
        startConversionEventImportRequest.shape.fileId.safeParse(fileId),
    ],
  ])("%s past 18 digits is refused before it reaches the database", (_label, parse) => {
    expect(parse(TOO_LONG).success).toBe(false)
    expect(parse("99999999999999999999").success).toBe(false)
    expect(parse("12abc").success).toBe(false)
  })

  test("an id of 18 digits is accepted", () => {
    expect(
      conversionEventImportIdParams.safeParse({ id: MAX_ID }).success,
    ).toBe(true)
    expect(adsConversionRuleIdParams.safeParse({ id: MAX_ID }).success).toBe(
      true,
    )
    expect(
      startConversionEventImportRequest.shape.fileId.safeParse(MAX_ID).success,
    ).toBe(true)
  })
})
