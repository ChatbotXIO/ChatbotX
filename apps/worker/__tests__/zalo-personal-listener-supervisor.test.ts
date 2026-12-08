import type { ZaloPersonalListenTarget } from "@chatbotx.io/business"
import type {
  ZaloListenerHandle,
  ZaloListenerHandlers,
} from "@chatbotx.io/integration-zalo-personal/runtime"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  listenerLeaseKey,
  RESTART_BACKOFF_MS,
  type SupervisorDeps,
  ZaloPersonalListenerSupervisor,
} from "../src/zalo-personal/listener-supervisor"

const OWNER = "replica-a"

const target = (id: string, iv = "iv-1"): ZaloPersonalListenTarget => ({
  id,
  workspaceId: "w1",
  inboxId: `inbox-${id}`,
  zaloUserId: `uid-${id}`,
  auth: {
    authType: "custom",
    zaloUserId: `uid-${id}`,
    session: { iv, tag: "t" },
  },
})

class SessionError extends Error {}

type Harness = {
  deps: SupervisorDeps
  leases: Map<string, string>
  handlers: Map<string, ZaloListenerHandlers>
  stops: Map<string, ReturnType<typeof vi.fn>>
  setTargets: (targets: ZaloPersonalListenTarget[]) => void
  advance: (ms: number) => void
  failNextStart: (error: unknown) => void
}

const withProxy = (
  id: string,
  proxyIv = "proxy-iv-1",
): ZaloPersonalListenTarget => {
  const base = target(id)
  return {
    ...base,
    auth: { ...base.auth, proxy: { iv: proxyIv, tag: "p" } },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const makeHarness = (capacity = 10): Harness => {
  let targets: ZaloPersonalListenTarget[] = []
  let clock = 1_000_000
  const leases = new Map<string, string>()
  const handlers = new Map<string, ZaloListenerHandlers>()
  const stops = new Map<string, ReturnType<typeof vi.fn>>()
  const startFailures: unknown[] = []

  const deps: SupervisorDeps = {
    owner: OWNER,
    capacity,
    listTargets: () => Promise.resolve(targets),
    lease: {
      claim: (key, owner) => {
        if (leases.has(key)) {
          return Promise.resolve(false)
        }
        leases.set(key, owner)
        return Promise.resolve(true)
      },
      renew: (key, owner) => Promise.resolve(leases.get(key) === owner),
      release: (key, owner) => {
        if (leases.get(key) !== owner) {
          return Promise.resolve(false)
        }
        leases.delete(key)
        return Promise.resolve(true)
      },
      ownerOf: (key) => Promise.resolve(leases.get(key) ?? null),
    },
    startListener: (auth, listenerHandlers) => {
      const failure = startFailures.shift()
      if (failure) {
        return Promise.reject(failure)
      }
      const uid = (auth as { zaloUserId: string }).zaloUserId
      handlers.set(uid, listenerHandlers)
      const stop = vi.fn()
      stops.set(uid, stop)
      return Promise.resolve<ZaloListenerHandle>({
        zaloUserId: uid,
        stop,
        phoneSync: {} as never,
      })
    },
    isSessionError: (error) => error instanceof SessionError,
    enqueueMessage: vi.fn(() => Promise.resolve()),
    recordUploadDone: vi.fn(() => Promise.resolve()),
    markListening: vi.fn(() => Promise.resolve()),
    markStopped: vi.fn(() => Promise.resolve()),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => clock,
  }

  return {
    deps,
    leases,
    handlers,
    stops,
    setTargets: (next) => {
      targets = next
    },
    advance: (ms) => {
      clock += ms
    },
    failNextStart: (error) => startFailures.push(error),
  }
}

describe("ZaloPersonalListenerSupervisor", () => {
  let harness: Harness
  let supervisor: ZaloPersonalListenerSupervisor

  beforeEach(() => {
    harness = makeHarness()
    supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
  })

  it("claims free accounts and opens one socket each", async () => {
    harness.setTargets([target("1"), target("2")])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds().sort()).toEqual(["1", "2"])
    expect(harness.leases.get(listenerLeaseKey("1"))).toBe(OWNER)
  })

  it("skips accounts another replica holds and respects capacity", async () => {
    harness = makeHarness(1)
    supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
    harness.leases.set(listenerLeaseKey("1"), "replica-b")
    harness.setTargets([target("1"), target("2"), target("3")])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["2"])
  })

  it("closes the socket and hands the lease back when the account leaves", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.setTargets([])
    await supervisor.sweep()
    expect(harness.stops.get("uid-1")).toHaveBeenCalled()
    expect(harness.leases.has(listenerLeaseKey("1"))).toBe(false)
    expect(supervisor.heldIds()).toEqual([])
  })

  it("restarts with the new session after a new QR scan", async () => {
    harness.setTargets([target("1", "iv-old")])
    await supervisor.sweep()
    await flush()
    const firstStop = harness.stops.get("uid-1")
    harness.setTargets([target("1", "iv-new")])
    await supervisor.sweep()
    expect(firstStop).toHaveBeenCalled()
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["1"])
    expect(harness.stops.get("uid-1")).not.toBe(firstStop)
  })

  it("stops without releasing when another replica took the lease", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.leases.set(listenerLeaseKey("1"), "replica-b")
    await supervisor.sweep()
    expect(harness.stops.get("uid-1")).toHaveBeenCalled()
    expect(harness.leases.get(listenerLeaseKey("1"))).toBe("replica-b")
  })

  it("flags a dead session for a QR scan instead of retrying it", async () => {
    harness.failNextStart(new SessionError("refused"))
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    expect(harness.deps.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      "session_expired",
    )
    expect(harness.leases.has(listenerLeaseKey("1"))).toBe(false)
  })

  it("backs off after a failed start, then retries", async () => {
    harness.failNextStart(new Error("network"))
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual([])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual([])
    harness.advance(RESTART_BACKOFF_MS[0])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["1"])
    expect(harness.deps.markStopped).not.toHaveBeenCalled()
  })

  it("flags a session the user replaced while the lease is ours", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.handlers.get("uid-1")?.onEnd("replaced", 3000)
    await flush()
    expect(harness.deps.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      "session_replaced",
    )
    expect(harness.leases.has(listenerLeaseKey("1"))).toBe(false)
  })

  it("does not flag a session another replica replaced", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.leases.set(listenerLeaseKey("1"), "replica-b")
    harness.handlers.get("uid-1")?.onEnd("replaced", 3000)
    await flush()
    expect(harness.deps.markStopped).not.toHaveBeenCalled()
    expect(harness.leases.get(listenerLeaseKey("1"))).toBe("replica-b")
  })

  it("retries a dropped socket after a pause", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.handlers.get("uid-1")?.onEnd("closed", 1006)
    await flush()
    expect(supervisor.heldIds()).toEqual([])
    harness.advance(RESTART_BACKOFF_MS[0])
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["1"])
  })

  it("ignores events from a socket it already dropped", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    const oldHandlers = harness.handlers.get("uid-1")
    harness.setTargets([])
    await supervisor.sweep()
    oldHandlers?.onEnd("replaced", 3000)
    oldHandlers?.onConnected?.()
    await flush()
    expect(harness.deps.markStopped).not.toHaveBeenCalled()
    expect(harness.deps.markListening).not.toHaveBeenCalled()
  })

  it("forwards messages and records the connection", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    const handlers = harness.handlers.get("uid-1")
    handlers?.onConnected?.()
    handlers?.onMessage({
      kind: "message",
      msgId: "m1",
      threadId: "contact",
      fromSelf: false,
      msgType: "webchat",
      content: "hi",
    })
    expect(harness.deps.markListening).toHaveBeenCalled()
    expect(harness.deps.enqueueMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      expect.objectContaining({ msgId: "m1" }),
    )
  })

  it("records a finished file upload for the send waiting on it", async () => {
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await flush()
    harness.handlers
      .get("uid-1")
      ?.onUploadDone?.({ fileId: "f1", fileUrl: "https://zalo.test/f1" })
    expect(harness.deps.recordUploadDone).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      { fileId: "f1", fileUrl: "https://zalo.test/f1" },
    )
  })

  it("closes a socket that finishes starting after shutdown", async () => {
    let resolveStart: (handle: ZaloListenerHandle) => void = () => undefined
    const stop = vi.fn()
    harness.deps.startListener = () =>
      new Promise((resolve) => {
        resolveStart = resolve
      })
    harness.setTargets([target("1")])
    await supervisor.sweep()
    await supervisor.stop()
    resolveStart({ zaloUserId: "uid-1", stop })
    await flush()
    expect(stop).toHaveBeenCalled()
    expect(harness.leases.has(listenerLeaseKey("1"))).toBe(false)
  })

  describe("old message sync", () => {
    const withHistory = () => {
      const sync = vi.fn(() => Promise.resolve())
      const listRuns = vi.fn((ids: string[]) =>
        Promise.resolve(
          ids.includes("1") ? [{ id: "run-1", integrationId: "1" }] : [],
        ),
      )
      harness.deps.history = { listRuns, sync }
      supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
      return { sync, listRuns }
    }

    it("drives a due run of a held account once its socket is connected", async () => {
      const { sync, listRuns } = withHistory()
      harness.setTargets([withProxy("1"), withProxy("2")])
      await supervisor.sweep()
      await flush()
      // Not connected yet: nothing is asked of Zalo.
      expect(listRuns).not.toHaveBeenCalled()

      harness.handlers.get("uid-1")?.onConnected?.()
      harness.handlers.get("uid-2")?.onConnected?.()
      await supervisor.sweep()
      await flush()

      expect(listRuns).toHaveBeenCalledWith(["1", "2"])
      expect(sync).toHaveBeenCalledTimes(1)
      expect(sync).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "run-1",
          target: expect.objectContaining({ id: "1" }),
        }),
      )
      const [{ isHeld }] = sync.mock.calls[0] as unknown as [
        { isHeld: () => boolean },
      ]
      expect(isHeld()).toBe(true)
    })

    it("does not start a second sync while one runs", async () => {
      const { sync } = withHistory()
      sync.mockImplementation(() => new Promise(() => undefined))
      harness.setTargets([withProxy("1")])
      await supervisor.sweep()
      await flush()
      harness.handlers.get("uid-1")?.onConnected?.()
      await supervisor.sweep()
      await supervisor.sweep()
      await flush()
      expect(sync).toHaveBeenCalledTimes(1)
    })

    it("tells a running sync once the account is dropped", async () => {
      const { sync } = withHistory()
      sync.mockImplementation(() => new Promise(() => undefined))
      harness.setTargets([withProxy("1")])
      await supervisor.sweep()
      await flush()
      harness.handlers.get("uid-1")?.onConnected?.()
      await supervisor.sweep()
      await flush()
      const [{ isHeld }] = sync.mock.calls[0] as unknown as [
        { isHeld: () => boolean },
      ]
      harness.setTargets([])
      await supervisor.sweep()
      expect(isHeld()).toBe(false)
    })

    it("waits for a proxy before syncing an account without one", async () => {
      const { sync, listRuns } = withHistory()
      harness.setTargets([target("1")])
      await supervisor.sweep()
      await flush()
      harness.handlers.get("uid-1")?.onConnected?.()
      await supervisor.sweep()
      await flush()
      expect(listRuns).not.toHaveBeenCalled()
      expect(sync).not.toHaveBeenCalled()
    })
  })
})

describe("ZaloPersonalListenerSupervisor with a channel proxy", () => {
  /** Fails `times` starts in a row, sweeping past each back-off. */
  const failStarts = async (
    harness: Harness,
    supervisor: ZaloPersonalListenerSupervisor,
    times: number,
  ) => {
    for (let attempt = 0; attempt < times; attempt++) {
      harness.failNextStart(new Error("fetch failed"))
      await supervisor.sweep()
      await flush()
      harness.advance(RESTART_BACKOFF_MS.at(-1) ?? 0)
    }
  }

  it("tests the proxy at the third failure in a row and stops the account when it is dead", async () => {
    const harness = makeHarness()
    const checkProxy = vi.fn(() => Promise.resolve({ ok: false }))
    harness.deps.checkProxy = checkProxy
    const supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
    harness.setTargets([withProxy("1")])

    await failStarts(harness, supervisor, 2)
    expect(checkProxy).not.toHaveBeenCalled()

    await failStarts(harness, supervisor, 1)
    expect(checkProxy).toHaveBeenCalledTimes(1)
    expect(harness.deps.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      "proxy_unreachable",
    )
  })

  it("tests the proxy again every third failure after it answered", async () => {
    const harness = makeHarness()
    const checkProxy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false })
    harness.deps.checkProxy = checkProxy
    const supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
    harness.setTargets([withProxy("1")])

    await failStarts(harness, supervisor, 3)
    expect(checkProxy).toHaveBeenCalledTimes(1)
    expect(harness.deps.markStopped).not.toHaveBeenCalled()

    await failStarts(harness, supervisor, 3)
    expect(checkProxy).toHaveBeenCalledTimes(2)
    expect(harness.deps.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1" }),
      "proxy_unreachable",
    )
  })

  it("keeps retrying when the proxy answers or the account has none", async () => {
    const harness = makeHarness()
    const checkProxy = vi.fn((auth: ZaloPersonalListenTarget["auth"]) =>
      Promise.resolve(
        (auth as { proxy?: unknown }).proxy ? { ok: true } : null,
      ),
    )
    harness.deps.checkProxy = checkProxy
    const supervisor = new ZaloPersonalListenerSupervisor(harness.deps)

    harness.setTargets([withProxy("1")])
    await failStarts(harness, supervisor, 3)
    harness.setTargets([target("2")])
    await failStarts(harness, supervisor, 3)

    expect(checkProxy).toHaveBeenCalledTimes(2)
    expect(harness.deps.markStopped).not.toHaveBeenCalled()
  })

  it("reopens the socket through a new proxy", async () => {
    const harness = makeHarness()
    const supervisor = new ZaloPersonalListenerSupervisor(harness.deps)
    harness.setTargets([withProxy("1", "proxy-old")])
    await supervisor.sweep()
    await flush()
    const firstStop = harness.stops.get("uid-1")

    harness.setTargets([withProxy("1", "proxy-new")])
    await supervisor.sweep()
    expect(firstStop).toHaveBeenCalled()
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["1"])
    expect(harness.stops.get("uid-1")).not.toBe(firstStop)
  })
})
