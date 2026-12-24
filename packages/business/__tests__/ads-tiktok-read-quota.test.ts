import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  mocks as harness,
  resetAdsReportMocks,
} from "./helpers/ads-report-harness"

// The TikTok request gate (Rate limits v1.3: 10 a second, 600 a minute per
// app and endpoint at the Basic level; 40100 waits 5 minutes) on the shared
// in-memory Redis, plus the report windows (365 days, 30 with days).

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))

import {
  TIKTOK_REPORT_MAX_DAYS,
  TIKTOK_REPORT_MAX_DAYS_BY_DAY,
} from "@chatbotx.io/integration-tiktok-ads"
import { reportWindowsOf } from "../src/ads-analytics/tiktok-network-rows"
import {
  chargeTiktokRequest,
  openTiktokThrottleGate,
} from "../src/ads-analytics/tiktok-read-quota"

const target = {
  appId: "app-1",
  advertiserId: "700",
  endpoint: "report/integrated/get",
}

beforeEach(() => {
  resetAdsReportMocks()
})

describe("chargeTiktokRequest", () => {
  test("600 requests a minute per app and endpoint; the 601st waits for the next minute", async () => {
    // 10 per second, 60 seconds: every request in its own second slot.
    let now = Date.UTC(2026, 11, 24, 10, 0, 0)
    for (let index = 0; index < 600; index += 1) {
      const at = now + Math.floor(index / 10) * 1000
      expect(await chargeTiktokRequest(target, () => at)).toEqual({
        allowed: true,
      })
    }
    now += 59_500
    expect(await chargeTiktokRequest(target, () => now)).toEqual({
      allowed: false,
      reason: "appThrottled",
      retryAfterSeconds: 1,
    })
    // Another endpoint has its own minute.
    expect(
      await chargeTiktokRequest({ ...target, endpoint: "ad/get" }, () => now),
    ).toEqual({ allowed: true })
  })

  test("an 11th request in one second waits for the next second", async () => {
    vi.useFakeTimers()
    try {
      let now = Date.UTC(2026, 11, 24, 10, 0, 0)
      const clock = () => now
      for (let index = 0; index < 10; index += 1) {
        await chargeTiktokRequest(target, clock)
      }
      const eleventh = chargeTiktokRequest(target, clock)
      now += 1000
      await vi.runAllTimersAsync()
      expect(await eleventh).toEqual({ allowed: true })
    } finally {
      vi.useRealTimers()
    }
  })

  test("a 40100 gate refuses until it closes; a 40133 gate only that advertiser", async () => {
    const now = Date.UTC(2026, 11, 24, 10, 0, 0)
    expect(await openTiktokThrottleGate(target, "appThrottled", now)).toBe(300)
    expect(await chargeTiktokRequest(target, () => now + 60_000)).toEqual({
      allowed: false,
      reason: "appThrottled",
      retryAfterSeconds: 240,
    })

    resetAdsReportMocks()
    await openTiktokThrottleGate(target, "advertiserThrottled", now)
    expect(await chargeTiktokRequest(target, () => now)).toMatchObject({
      allowed: false,
      reason: "accountThrottled",
    })
    expect(
      await chargeTiktokRequest({ ...target, advertiserId: "701" }, () => now),
    ).toEqual({ allowed: true })
  })

  test("other answers open no gate; Redis down lets the request through", async () => {
    expect(await openTiktokThrottleGate(target, "tokenInvalid")).toBeNull()
    harness.failing.add("getAll")
    expect(await chargeTiktokRequest(target)).toEqual({ allowed: true })
  })
})

describe("reportWindowsOf", () => {
  test("365 days without the day dimension: 366 days are two windows", () => {
    expect(
      reportWindowsOf("2025-12-01", "2026-12-01", TIKTOK_REPORT_MAX_DAYS),
    ).toEqual([
      { startDate: "2025-12-01", endDate: "2026-11-30" },
      { startDate: "2026-12-01", endDate: "2026-12-01" },
    ])
    expect(
      reportWindowsOf("2025-12-01", "2026-11-30", TIKTOK_REPORT_MAX_DAYS),
    ).toHaveLength(1)
  })

  test("30 days with the day dimension: 31 days are two windows", () => {
    expect(
      reportWindowsOf(
        "2026-12-01",
        "2026-12-31",
        TIKTOK_REPORT_MAX_DAYS_BY_DAY,
      ),
    ).toEqual([
      { startDate: "2026-12-01", endDate: "2026-12-30" },
      { startDate: "2026-12-31", endDate: "2026-12-31" },
    ])
  })
})
