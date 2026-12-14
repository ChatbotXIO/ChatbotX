import { stepTypes } from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import {
  adEventStepChannelNotice,
  isAdEventStepAvailable,
} from "../ad-event-step-channels"

describe("adEventStepChannelNotice", () => {
  test("a step placed on a channel it cannot run on is flagged", () => {
    expect(
      adEventStepChannelNotice(stepTypes.enum.sendMetaCapiEvent, "zalo"),
    ).toEqual({ kind: "unsupported" })
  })

  test("an omnichannel or unset node lists who is reported", () => {
    expect(
      adEventStepChannelNotice(stepTypes.enum.sendMetaCapiEvent, "omnichannel"),
    ).toEqual({
      kind: "partial",
      channels: ["messenger", "instagram", "whatsapp"],
    })
    expect(
      adEventStepChannelNotice(stepTypes.enum.sendGoogleAdsConversion, null),
    ).toEqual({ kind: "partial", channels: ["whatsapp", "messenger", "zalo"] })
  })

  test("a supported channel or another step has no notice", () => {
    expect(
      adEventStepChannelNotice(stepTypes.enum.sendMetaCapiEvent, "whatsapp"),
    ).toBeNull()
    expect(
      adEventStepChannelNotice(stepTypes.enum.addContactTag, "zalo"),
    ).toBeNull()
  })
})

describe("isAdEventStepAvailable", () => {
  test("other steps and groups are always offered", () => {
    expect(isAdEventStepAvailable(stepTypes.enum.addContactTag, "zalo")).toBe(
      true,
    )
    expect(isAdEventStepAvailable(null, "zalo")).toBe(true)
  })
})
