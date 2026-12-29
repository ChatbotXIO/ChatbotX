import { describe, expect, test } from "vitest"
import {
  findGoogleAnswer,
  googleLeadAdKeys,
  googleLeadClickId,
  normaliseGoogleAnswers,
  parseGoogleLeadBody,
} from "../src/ads-lead/google-lead-payload"

const bodyWith = (extra: string) =>
  `{"lead_id":"l1","google_key":"k",${extra}"user_column_data":[]}`

describe("google lead payload", () => {
  test("keeps an id above 2^53 exactly, as a number or as a string", () => {
    const asNumber = parseGoogleLeadBody(
      bodyWith(
        '"form_id": 9007199254740993, "campaign_id":"9007199254740995",',
      ),
    )
    expect(asNumber?.form_id).toBe("9007199254740993")
    expect(asNumber?.campaign_id).toBe("9007199254740995")
  })

  test("does not rewrite a number-looking text inside an answer", () => {
    const parsed = parseGoogleLeadBody(
      '{"lead_id":"l1","google_key":"k","user_column_data":[{"column_id":"NOTE","string_value":"\\"form_id\\": 12345678901234567890,"}]}',
    )
    expect(parsed?.user_column_data[0]?.string_value).toBe(
      '"form_id": 12345678901234567890,',
    )
  })

  test("refuses what is not a lead without returning any of it", () => {
    expect(parseGoogleLeadBody("not json at all")).toBeNull()
    expect(parseGoogleLeadBody('{"lead_id":"l1"}')).toBeNull()
    expect(parseGoogleLeadBody('{"google_key":"k"}')).toBeNull()
    expect(parseGoogleLeadBody(bodyWith('"form_id": "abc",'))).toBeNull()
  })

  test("reads either name of the answer value and ignores fields it does not know", () => {
    const parsed = parseGoogleLeadBody(
      '{"lead_id":"l1","google_key":"k","something_new":1,"user_column_data":[{"column_id":"EMAIL","column_value":" a@b.test "},{"column_id":"PHONE_NUMBER","string_value":"+8412"}]}',
    )
    const answers = normaliseGoogleAnswers(parsed?.user_column_data ?? [])
    expect(findGoogleAnswer(answers, "EMAIL")).toBe("a@b.test")
    expect(findGoogleAnswer(answers, "PHONE_NUMBER")).toBe("+8412")
    expect(findGoogleAnswer(answers, "FULL_NAME")).toBeUndefined()
  })

  test("names the ad only when Google names the ad group and the creative", () => {
    const only = (extra: string) => {
      const payload = parseGoogleLeadBody(bodyWith(extra))
      if (!payload) {
        throw new Error("not a lead")
      }
      return googleLeadAdKeys(payload)
    }
    expect(
      only('"campaign_id":"7","adgroup_id":"3","creative_id":"4",'),
    ).toEqual({ adId: "3~4", adsetId: "3", campaignId: "7" })
    expect(only('"campaign_id":"7","adgroup_id":"3",')).toEqual({
      adId: null,
      adsetId: "3",
      campaignId: "7",
    })
    expect(only('"campaign_id":"7",')).toEqual({
      adId: null,
      adsetId: null,
      campaignId: "7",
    })
  })

  test("keeps the click id of the lead, and drops one that is unusable without losing the lead", () => {
    const click = "Cj0KCQiA-click-id-0001"
    expect(
      googleLeadClickId(
        parseGoogleLeadBody(bodyWith(`"gcl_id":"${click}",`)) as never,
      ),
    ).toBe(click)
    for (const unusable of ['"gcl_id":"short",', '"gcl_id":12345,', ""]) {
      const parsed = parseGoogleLeadBody(bodyWith(unusable))
      expect(parsed?.lead_id).toBe("l1")
      expect(googleLeadClickId(parsed as never)).toBeNull()
    }
  })
})
