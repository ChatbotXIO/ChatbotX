import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock("../../logger", () => ({ logger: mocks.logger }))

import {
  type AdsCapability,
  metaAdsCapability,
  reportMetaAdsCapability,
} from "../capability"

const metaError = (code: number, subCode?: number) =>
  new FacebookAdsException("failed", 400, code, subCode)

describe("metaAdsCapability", () => {
  test.each<[string, number, AdsCapability]>([
    ["expired token", 190, "reconnect"],
    ["missing permission", 200, "reconnect"],
    ["permission not granted or removed (10)", 10, "reconnect"],
    ["throttle", 17, "available"],
    ["unknown code", 999, "available"],
  ])("%s (%i) answers %s", (_name, code, expected) => {
    expect(metaAdsCapability(metaError(code))).toBe(expected)
  })

  test("an ad account the person cannot access (100/33) is never reconnect or pending", () => {
    expect(metaAdsCapability(metaError(100, 33))).toBe("available")
  })

  test("an error that is not a Graph error is available", () => {
    expect(metaAdsCapability(new Error("boom"))).toBe("available")
  })
})

describe("reportMetaAdsCapability", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("logs a warning, never an error, when the check would not answer available", () => {
    reportMetaAdsCapability(
      "setMessagingAdStatus",
      new FacebookAdsException("token", 400, 190),
    )
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      {
        network: "meta",
        action: "setMessagingAdStatus",
        capability: "reconnect",
      },
      expect.any(String),
    )
    expect(mocks.logger.error).not.toHaveBeenCalled()
  })

  test("stays silent when the answer is available", () => {
    reportMetaAdsCapability("createMessagingAd", new Error("boom"))
    expect(mocks.logger.warn).not.toHaveBeenCalled()
    expect(mocks.logger.info).not.toHaveBeenCalled()
  })
})
