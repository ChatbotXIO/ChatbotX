// @vitest-environment node
import { describe, expect, test } from "vitest"
import { retryDelayMs } from "../src/ads-attention/webhook-dispatch"
import {
  adsAttentionSummaryPayloadSchema,
  buildAdsAttentionSummaryPayload,
} from "../src/ads-attention/webhook-payload"

describe("buildAdsAttentionSummaryPayload", () => {
  const window = {
    id: "801",
    workspaceId: "101",
    network: "meta" as const,
    adAccountKey: "act_123",
    windowStart: new Date("2026-12-26T08:15:00.000Z"),
    windowEnd: new Date("2026-12-26T08:20:00.000Z"),
    memberCount: 30,
    counts: {
      "rejected:opened:parent": 4,
      "deliveryIssue:opened:limit": 25,
      "deliveryIssue:resolved:opening": 1,
      "unknownKind:opened:limit": 9,
    },
  }

  test("lists the counts largest first, skips an unknown key and marks a cut sample", () => {
    const payload = buildAdsAttentionSummaryPayload(window, [
      "attention_opened-1",
    ])
    expect(adsAttentionSummaryPayloadSchema.parse(payload)).toEqual(payload)
    expect(payload.summary.counts).toEqual([
      {
        kind: "deliveryIssue",
        transition: "opened",
        reason: "limit",
        count: 25,
      },
      { kind: "rejected", transition: "opened", reason: "parent", count: 4 },
      {
        kind: "deliveryIssue",
        transition: "resolved",
        reason: "opening",
        count: 1,
      },
    ])
    expect(payload.summary.truncated).toBe(true)
    expect(payload.event_id).toBe("attention_summary-801")
    expect(payload.occurred_at).toBe("2026-12-26T08:20:00.000Z")
  })
})

describe("retryDelayMs", () => {
  test("doubles from 5 s and stops at 1 hour, within the jitter", () => {
    expect(retryDelayMs(0, () => 0.5)).toBe(5000)
    expect(retryDelayMs(3, () => 0.5)).toBe(40_000)
    expect(retryDelayMs(40, () => 1)).toBe(Math.round(3_600_000 * 1.2))
    expect(retryDelayMs(0, () => 0)).toBe(4000)
  })
})
