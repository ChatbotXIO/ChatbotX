import type { AdsAttentionAccountSyncHealth } from "@chatbotx.io/database/repositories"
import { describe, expect, test } from "vitest"
import {
  judgeSyncHealth,
  OVERDUE_GRACE_MS,
  STRANDED_QUEUE_MS,
} from "../src/ads-attention/sync-health"
import { STALLED_AFTER_MS } from "../src/ads-sync/health"

const NOW = new Date("2026-12-26T12:00:00Z")
const MINUTE_MS = 60_000
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * MINUTE_MS)

type SyncState = NonNullable<AdsAttentionAccountSyncHealth["syncState"]>

const idleState = (overrides: Partial<SyncState> = {}): SyncState => ({
  status: "idle",
  lastHeartbeatAt: null,
  queuedSince: null,
  nextSyncAt: new Date(NOW.getTime() + 30 * MINUTE_MS),
  cadenceMinutes: 60,
  failingSince: null,
  failureReasonCode: null,
  lastErrorCategory: null,
  ...overrides,
})

const account = (
  overrides: Partial<AdsAttentionAccountSyncHealth> = {},
): AdsAttentionAccountSyncHealth => ({
  lifecycle: "active",
  isTombstoned: false,
  activeAccessCount: 1,
  activeAuthorizations: [{ kind: "facebookAdsWorkspace", id: "source-1" }],
  hasReconnectRequiredAccess: false,
  lastReadRevision: 0,
  syncState: idleState(),
  ...overrides,
})

const judge = (input: Partial<Parameters<typeof judgeSyncHealth>[0]> = {}) =>
  judgeSyncHealth({
    account: account(),
    isSyncEnabled: true,
    syncFailingRevision: null,
    authorizationStates: [{ status: "connected", expiresAt: null }],
    now: NOW,
    ...input,
  })

describe("judgeSyncHealth", () => {
  test("a running pass without a heartbeat is a dead worker, whatever the last error was", () => {
    const health = judge({
      account: account({
        syncState: idleState({
          status: "running",
          lastHeartbeatAt: new Date(NOW.getTime() - STALLED_AFTER_MS - 1),
          lastErrorCategory: "throttled",
        }),
      }),
    })
    expect(health.syncFailing).toEqual({
      state: "failing",
      reasonCode: "stalled",
    })
  })

  test("work queued six hours ago is stranded although every redrive renewed its queue deadline (queuedSince is kept)", () => {
    const health = judge({
      account: account({
        syncState: idleState({
          status: "queued",
          queuedSince: minutesAgo(360),
        }),
      }),
    })
    expect(health.syncFailing).toEqual({
      state: "failing",
      reasonCode: "stranded",
    })
  })

  test("a stall the scheduler already requeued stays failing: the evidence was written before the new token", () => {
    const health = judge({
      account: account({
        syncState: idleState({
          status: "queued",
          queuedSince: minutesAgo(1),
          failingSince: minutesAgo(1),
          failureReasonCode: "stalled",
        }),
      }),
    })
    expect(health.syncFailing).toEqual({
      state: "failing",
      reasonCode: "stalled",
    })
  })

  test("a failed pass stays failing after a later throttle, until a pass reads the account again", () => {
    const health = judge({
      account: account({
        syncState: idleState({
          failingSince: minutesAgo(90),
          failureReasonCode: "transient",
          lastErrorCategory: "throttled",
        }),
      }),
    })
    expect(health.syncFailing).toEqual({
      state: "failing",
      reasonCode: "transient",
    })
  })

  test("a reconnect or a removed connection is not a failing sync", () => {
    for (const failureReasonCode of ["reconnectRequired", "notConnected"]) {
      const health = judge({
        account: account({
          syncState: idleState({
            failingSince: minutesAgo(5),
            failureReasonCode,
          }),
        }),
      })
      expect(health.syncFailing).toEqual({ state: "healthy" })
    }
  })

  test("an idle account past its schedule by more than the grace is overdue; a parked one is not", () => {
    const overdue = judge({
      account: account({
        syncState: idleState({
          nextSyncAt: new Date(
            NOW.getTime() - OVERDUE_GRACE_MS - 2 * 60 * MINUTE_MS,
          ),
        }),
      }),
    })
    expect(overdue.syncFailing).toEqual({
      state: "failing",
      reasonCode: "overdue",
    })
    const parked = judge({
      account: account({
        syncState: idleState({ nextSyncAt: null, cadenceMinutes: null }),
      }),
    })
    expect(parked.syncFailing).toEqual({ state: "healthy" })
  })

  test("an open syncFailing resolves only after a pass read the account (by revision, never by clock); a claim alone is not recovery", () => {
    const runningAgain = account({
      lastReadRevision: 4,
      syncState: idleState({
        status: "running",
        lastHeartbeatAt: minutesAgo(1),
      }),
    })
    expect(
      judge({ account: runningAgain, syncFailingRevision: 7 }).syncFailing,
    ).toEqual({ state: "unknown" })
    // A read recorded after the item's last write recovers, whatever the clocks of the two writers said.
    const readAgain = account({ lastReadRevision: 9 })
    expect(
      judge({ account: readAgain, syncFailingRevision: 7 }).syncFailing,
    ).toEqual({ state: "healthy" })
  })

  test("reconnect needs no sync state: no active path left and one lost because it must be reconnected", () => {
    const health = judge({
      account: account({
        activeAccessCount: 0,
        hasReconnectRequiredAccess: true,
        syncState: null,
      }),
    })
    expect(health.reconnect).toEqual({
      state: "failing",
      reasonCode: "reconnectRequired",
    })
    expect(health.syncFailing).toEqual({ state: "unknown" })
    expect(
      judge({
        account: account({
          activeAccessCount: 1,
          hasReconnectRequiredAccess: true,
        }),
      }).reconnect,
    ).toEqual({ state: "healthy" })
  })

  test("with the network's sync off the sync verdict is unknown; an account that is not active is not failing", () => {
    expect(judge({ isSyncEnabled: false }).syncFailing).toEqual({
      state: "unknown",
    })
    expect(
      judge({
        account: account({
          lifecycle: "notSelected",
          syncState: idleState({
            failingSince: minutesAgo(5),
            failureReasonCode: "unknown",
          }),
        }),
      }).syncFailing,
    ).toEqual({ state: "healthy" })
  })

  test("the next check is the deadline the state can cross: the heartbeat, the queue, the schedule", () => {
    const heartbeatAt = minutesAgo(1)
    expect(
      judge({
        account: account({
          syncState: idleState({
            status: "running",
            lastHeartbeatAt: heartbeatAt,
          }),
        }),
      }).nextCheckAt,
    ).toEqual(new Date(heartbeatAt.getTime() + STALLED_AFTER_MS + 1))
    const queuedSince = minutesAgo(2)
    expect(
      judge({
        account: account({
          syncState: idleState({ status: "queued", queuedSince }),
        }),
      }).nextCheckAt,
    ).toEqual(new Date(queuedSince.getTime() + STRANDED_QUEUE_MS + 1))
    expect(
      judge({
        account: account({ syncState: idleState({ nextSyncAt: null }) }),
      }).nextCheckAt,
    ).toBeNull()
  })

  test("every active path's connection stored as lapsed opens reconnect before any sync notices; one usable connection keeps it closed", () => {
    const twoPaths = account({
      activeAccessCount: 2,
      activeAuthorizations: [
        { kind: "messagingAdsConnection", id: "conn-1" },
        { kind: "messagingAdsConnection", id: "conn-2" },
      ],
    })
    expect(
      judge({
        account: twoPaths,
        authorizationStates: [
          { status: "reconnectRequired", expiresAt: null },
          { status: "reconnectRequired", expiresAt: null },
        ],
      }).reconnect,
    ).toEqual({ state: "failing", reasonCode: "reconnectRequired" })
    expect(
      judge({
        account: twoPaths,
        authorizationStates: [
          { status: "reconnectRequired", expiresAt: null },
          { status: "connected", expiresAt: null },
        ],
      }).reconnect,
    ).toEqual({ state: "healthy" })
  })

  test("an unknown connection state (TikTok, a removed connection) or a cut path list never opens reconnect", () => {
    expect(
      judge({ authorizationStates: [{ status: "unknown", expiresAt: null }] })
        .reconnect,
    ).toEqual({ state: "healthy" })
    // 21 active paths, 20 read: not judged from connection states.
    expect(
      judge({
        account: account({ activeAccessCount: 21 }),
        authorizationStates: Array.from({ length: 20 }, () => ({
          status: "reconnectRequired" as const,
          expiresAt: null,
        })),
      }).reconnect,
    ).toEqual({ state: "healthy" })
  })

  test("a connection that expires before the next sync deadline is checked again right after it expires", () => {
    const expiresAt = new Date(NOW.getTime() + 5 * MINUTE_MS)
    expect(
      judge({ authorizationStates: [{ status: "connected", expiresAt }] })
        .nextCheckAt,
    ).toEqual(new Date(expiresAt.getTime() + 1))
    // Also with the network's sync off (no sync deadline at all).
    expect(
      judge({
        isSyncEnabled: false,
        authorizationStates: [{ status: "connected", expiresAt }],
      }).nextCheckAt,
    ).toEqual(new Date(expiresAt.getTime() + 1))
  })
})
