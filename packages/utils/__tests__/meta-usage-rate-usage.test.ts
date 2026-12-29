import { describe, expect, test } from "vitest"
import {
  rateUsageFromError,
  rateUsageFromHeaders,
  worstRateUsage,
} from "../src/meta-usage"

const headers = (values: Record<string, string>) => new Headers(values)
const buc = (entries: Record<string, Record<string, number>[]>) => ({
  "x-business-use-case-usage": JSON.stringify(entries),
})

describe("rateUsageFromHeaders", () => {
  test("is null without headers or without a usage header", () => {
    expect(rateUsageFromHeaders(undefined)).toBeNull()
    expect(rateUsageFromHeaders(headers({}))).toBeNull()
  })

  test("is null when the header is garbled", () => {
    expect(
      rateUsageFromHeaders(
        headers({ "x-business-use-case-usage": "not json" }),
      ),
    ).toBeNull()
    expect(
      rateUsageFromHeaders(headers({ "x-business-use-case-usage": '"text"' })),
    ).toBeNull()
  })

  test("reads the highest figure over every bucket and the longest regain estimate", () => {
    const reading = rateUsageFromHeaders(
      headers(
        buc({
          "1": [{ call_count: 12, total_time: 30 }],
          "2": [
            { total_cputime: 71, estimated_time_to_regain_access: 2 },
            { call_count: 5, estimated_time_to_regain_access: 5 },
          ],
        }),
      ),
    )
    expect(reading).toEqual({ usagePercent: 71, regainAfterMs: 300_000 })
  })

  test("a zero reading is a reading, with no regain time", () => {
    expect(
      rateUsageFromHeaders(headers(buc({ "1": [{ call_count: 0 }] }))),
    ).toEqual({ usagePercent: 0, regainAfterMs: null })
  })

  test("takes the app header when it is the higher one", () => {
    const reading = rateUsageFromHeaders(
      headers({
        ...buc({ "1": [{ call_count: 10 }] }),
        "x-app-usage": '{"call_count":40,"total_time":55}',
      }),
    )
    expect(reading).toEqual({ usagePercent: 55, regainAfterMs: null })
  })

  test("the app header alone is a reading", () => {
    expect(
      rateUsageFromHeaders(headers({ "x-app-usage": '{"call_count":20}' })),
    ).toEqual({ usagePercent: 20, regainAfterMs: null })
  })

  test("a garbled app header does not poison a valid business reading", () => {
    expect(
      rateUsageFromHeaders(
        headers({
          ...buc({ "1": [{ call_count: 40 }] }),
          "x-app-usage": '{"call_count":"x"}',
        }),
      ),
    ).toEqual({ usagePercent: 40, regainAfterMs: null })
  })

  test("a header with no readable entry is no reading", () => {
    for (const garbled of ["{}", '{"1":[null]}', '{"1":"x"}']) {
      expect(
        rateUsageFromHeaders(headers({ "x-business-use-case-usage": garbled })),
      ).toBeNull()
    }
  })
})

describe("worstRateUsage", () => {
  test("is null when there is no reading", () => {
    expect(worstRateUsage([])).toBeNull()
    expect(worstRateUsage([null, undefined])).toBeNull()
  })

  test("takes the highest of each figure and ignores missing ones", () => {
    expect(
      worstRateUsage([
        { usagePercent: 40, regainAfterMs: null },
        null,
        { usagePercent: 20, regainAfterMs: 60_000 },
      ]),
    ).toEqual({ usagePercent: 40, regainAfterMs: 60_000 })
  })

  test("ignores a non-finite figure", () => {
    expect(
      worstRateUsage([
        { usagePercent: Number.NaN, regainAfterMs: null },
        { usagePercent: 30, regainAfterMs: null },
      ]),
    ).toEqual({ usagePercent: 30, regainAfterMs: null })
  })

  test("keeps a figure null when no reading carried it", () => {
    expect(
      worstRateUsage([{ usagePercent: null, regainAfterMs: null }]),
    ).toEqual({ usagePercent: null, regainAfterMs: null })
  })
})

describe("rateUsageFromError", () => {
  const originWith = (values: Record<string, string>) => ({
    response: { headers: headers(values) },
  })

  test("reads the headers of the origin error's response", () => {
    const error = {
      getOriginError: () => originWith(buc({ "1": [{ call_count: 95 }] })),
    }
    expect(rateUsageFromError(error)).toEqual({
      usagePercent: 95,
      regainAfterMs: null,
    })
  })

  test("reads an error that is itself the response error", () => {
    expect(
      rateUsageFromError(originWith(buc({ "1": [{ call_count: 7 }] }))),
    ).toEqual({ usagePercent: 7, regainAfterMs: null })
  })

  test("is null for an error with no response or no headers", () => {
    expect(rateUsageFromError(new Error("timeout"))).toBeNull()
    expect(rateUsageFromError({ getOriginError: () => undefined })).toBeNull()
    expect(rateUsageFromError({ response: {} })).toBeNull()
    expect(rateUsageFromError(null)).toBeNull()
  })
})
