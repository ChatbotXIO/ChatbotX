import type { SyncHealth } from "@chatbotx.io/business/ads-sync/schema"
import { describe, expect, test } from "vitest"
import {
  inventoryNoticeOf,
  inventorySyncSignature,
  isInventorySyncActive,
} from "../ads-campaigns-sync-notice"

const account = (
  adAccountId: string,
  over: Partial<SyncHealth["accounts"][number]> = {},
) =>
  ({
    network: "meta",
    adAccountId,
    health: "ok",
    pending: false,
    lastSyncedAt: "2026-12-26T10:00:00.000Z",
    ...over,
  }) as SyncHealth["accounts"][number]

const networkStatus = (
  discovery: SyncHealth["networkStatuses"][number]["discovery"]["status"],
  syncStatus: SyncHealth["networkStatuses"][number]["syncStatus"] = "on",
) =>
  ({
    network: "meta",
    syncStatus,
    discovery: { status: discovery, lastCompletedAt: null },
  }) as SyncHealth["networkStatuses"][number]

const health = (
  accounts: SyncHealth["accounts"],
  discovery: SyncHealth["networkStatuses"][number]["discovery"]["status"] = "ok",
) => ({ accounts, networkStatuses: [networkStatus(discovery)] })

const listed = [{ network: "meta", adAccountId: "act_1" }]

describe("inventoryNoticeOf", () => {
  test("says the first sync is not done while no listed account has been read", () => {
    expect(
      inventoryNoticeOf(
        health([account("act_1", { lastSyncedAt: null, health: "syncing" })]),
        listed,
      ),
    ).toBe("firstSync")
  })

  test("an empty list is not 'no campaigns' while the accounts are still being listed", () => {
    expect(inventoryNoticeOf(health([], "discovering"), [])).toBe("firstSync")
    expect(inventoryNoticeOf(health([], "ok"), [])).toBe("none")
    expect(inventoryNoticeOf(health([], "notStarted"), [])).toBe("none")
  })

  test("a failed first read or a failed listing is a problem to show, not 'being copied' or 'no campaigns'", () => {
    expect(
      inventoryNoticeOf(
        health([account("act_1", { lastSyncedAt: null, health: "failing" })]),
        listed,
      ),
    ).toBe("attention")
    expect(inventoryNoticeOf(health([], "failed"), [])).toBe("attention")
  })

  test("a network switched off is not being listed", () => {
    expect(
      inventoryNoticeOf(
        {
          accounts: [],
          networkStatuses: [networkStatus("failed", "switchedOff")],
        },
        [],
      ),
    ).toBe("none")
  })

  test("asks for attention when a listed account failed, is late, was cut or waits", () => {
    for (const status of [
      "failing",
      "delayed",
      "incomplete",
      "waiting",
    ] as const) {
      expect(
        inventoryNoticeOf(
          health([account("act_1", { health: status })]),
          listed,
        ),
      ).toBe("attention")
    }
  })

  test("is quiet for a healthy or syncing account, and ignores accounts the tree does not list", () => {
    expect(
      inventoryNoticeOf(
        health([account("act_1", { health: "syncing" })]),
        listed,
      ),
    ).toBe("none")
    expect(
      inventoryNoticeOf(
        health([account("act_1"), account("act_2", { health: "failing" })]),
        listed,
      ),
    ).toBe("none")
  })
})

describe("isInventorySyncActive and inventorySyncSignature", () => {
  test("active while an account has a pass pending or a listing runs", () => {
    expect(isInventorySyncActive(undefined)).toBe(false)
    expect(isInventorySyncActive(health([account("act_1")]))).toBe(false)
    expect(
      isInventorySyncActive(health([account("act_1", { pending: true })])),
    ).toBe(true)
    expect(isInventorySyncActive(health([], "discovering"))).toBe(true)
  })

  test("the signature moves when a sync ends or a listing completes, not when nothing changed", () => {
    const before = health([account("act_1", { lastSyncedAt: null })])
    const after = health([account("act_1")])

    expect(inventorySyncSignature(before)).toBe(inventorySyncSignature(before))
    expect(inventorySyncSignature(after)).not.toBe(
      inventorySyncSignature(before),
    )
  })
})
