import { beforeEach, describe, expect, test, vi } from "vitest"
import { mocks, resetAdsReportMocks } from "./helpers/ads-report-harness"

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))

import {
  MAX_SNAPSHOTS_PER_WORKSPACE,
  SLOW_SOURCE_SNAPSHOT_FRESH_MS,
  saveSnapshot,
} from "../src/ads-analytics/ad-performance-snapshot-store"

const MINUTE = 60_000

const ttlMinutesOf = (key: string): number => {
  const entry = mocks.kv.get(key)
  return Math.round(((entry?.expiresAt ?? 0) - Date.now()) / MINUTE)
}

beforeEach(() => {
  resetAdsReportMocks()
})

describe("snapshot retention", () => {
  test("a snapshot stays readable twice its fresh window: 30 minutes by default (Meta), 2 hours for a slow source", async () => {
    const base = { builtAt: Date.now(), bytes: 10 }
    await saveSnapshot({
      workspaceId: "1",
      keyHash: "meta",
      snapshot: { ...base, id: "meta-snap" },
    })
    await saveSnapshot({
      workspaceId: "1",
      keyHash: "google",
      snapshot: {
        ...base,
        id: "google-snap",
        freshForMs: SLOW_SOURCE_SNAPSHOT_FRESH_MS,
      },
    })

    expect(ttlMinutesOf("ads:report:snap:1:meta-snap")).toBe(30)
    expect(ttlMinutesOf("ads:report:ptr:meta")).toBe(30)
    expect(ttlMinutesOf("ads:report:snap:1:google-snap")).toBe(120)
    expect(ttlMinutesOf("ads:report:ptr:google")).toBe(120)
  })

  test("an index entry leaves at its own expiry: a Meta snapshot after 30 minutes, a slow source's after 2 hours", async () => {
    vi.useFakeTimers({ now: Date.now() })
    const save = (id: string, keyHash: string, freshForMs?: number) =>
      saveSnapshot({
        workspaceId: "1",
        keyHash,
        snapshot: {
          id,
          builtAt: Date.now(),
          bytes: 10,
          ...(freshForMs ? { freshForMs } : {}),
        },
      })
    await save("meta-old", "meta-1")
    await save("google-old", "google-1", SLOW_SOURCE_SNAPSHOT_FRESH_MS)

    vi.advanceTimersByTime(31 * MINUTE)
    // Saving trims the index.
    await save("meta-new", "meta-2")

    const members = [...(mocks.zsets.get("ads:report:index:1")?.keys() ?? [])]
    expect(members).toEqual(["google-old:10", "meta-new:10"])
    vi.advanceTimersByTime(90 * MINUTE)
    await save("meta-newer", "meta-3")
    expect([...(mocks.zsets.get("ads:report:index:1")?.keys() ?? [])]).toEqual([
      "meta-newer:10",
    ])
    vi.useRealTimers()
  })

  test("at the entry limit the snapshot just saved stays, even when older slow-source entries outlive it", async () => {
    for (let n = 0; n < MAX_SNAPSHOTS_PER_WORKSPACE; n++) {
      await saveSnapshot({
        workspaceId: "1",
        keyHash: `google-${n}`,
        snapshot: {
          id: `google-${n}`,
          builtAt: Date.now() - (MAX_SNAPSHOTS_PER_WORKSPACE - n) * 1000,
          bytes: 10,
          freshForMs: SLOW_SOURCE_SNAPSHOT_FRESH_MS,
        },
      })
    }

    await saveSnapshot({
      workspaceId: "1",
      keyHash: "meta",
      snapshot: { id: "meta-fresh", builtAt: Date.now(), bytes: 10 },
    })

    const members = [...(mocks.zsets.get("ads:report:index:1")?.keys() ?? [])]
    expect(members).toHaveLength(MAX_SNAPSHOTS_PER_WORKSPACE)
    expect(members).toContain("meta-fresh:10")
    expect(members).not.toContain("google-0:10")
    expect(mocks.kv.has("ads:report:snap:1:meta-fresh")).toBe(true)
    expect(mocks.kv.has("ads:report:snap:1:google-0")).toBe(false)
  })
})
