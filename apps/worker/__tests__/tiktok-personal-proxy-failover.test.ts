import { describe, expect, it, vi } from "vitest"
import {
  PROXY_CHECK_AFTER_FAILURES,
  type ProxyFailoverStatus,
  type SupervisorDeps,
  TiktokPersonalListenerSupervisor,
} from "../src/tiktok-personal/listener-supervisor"

const target = {
  id: "int-1",
  workspaceId: "ws-1",
  tiktokUserId: "111",
  auth: { session: { iv: "a", tag: "b" } },
} as unknown as Awaited<ReturnType<SupervisorDeps["listTargets"]>>[number]

const flush = async () => {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const HOUR = 60 * 60 * 1000

const setup = (failover: ProxyFailoverStatus | null) => {
  let clock = 1_000_000
  const startListener = vi.fn(() =>
    Promise.reject<never>(new Error("socket refused")),
  )
  const failoverProxy = vi.fn(async () => failover)
  const markProxyUnreachable = vi.fn(async () => undefined)
  const markStopped = vi.fn(async () => undefined)
  const deps: SupervisorDeps = {
    owner: "me",
    capacity: 5,
    listTargets: vi.fn(async () => [target]),
    lease: {
      claim: vi.fn(async () => true),
      renew: vi.fn(async () => true),
      release: vi.fn(async () => true),
    },
    startListener,
    isSessionError: () => false,
    enqueueMessage: vi.fn(async () => undefined),
    markListening: vi.fn(async () => undefined),
    markStopped,
    failoverProxy,
    markProxyUnreachable,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => clock,
  }
  const supervisor = new TiktokPersonalListenerSupervisor(deps)
  /** One sweep that fails to start, then the wait past its backoff. */
  const failOnce = async () => {
    await supervisor.sweep()
    await flush()
    clock += HOUR
  }
  return {
    supervisor,
    startListener,
    failoverProxy,
    markProxyUnreachable,
    markStopped,
    failOnce,
  }
}

describe("TikTok personal proxy failover", () => {
  it("tests the proxies only after several failures in a row", async () => {
    const { failoverProxy, failOnce } = setup("ok")
    for (let step = 1; step < PROXY_CHECK_AFTER_FAILURES; step += 1) {
      await failOnce()
    }
    expect(failoverProxy).not.toHaveBeenCalled()

    await failOnce()
    expect(failoverProxy).toHaveBeenCalledTimes(1)
    expect(failoverProxy).toHaveBeenCalledWith(target)
  })

  it("retries at once after moving to another proxy", async () => {
    const { supervisor, startListener, failoverProxy, failOnce } =
      setup("switched")
    for (let step = 0; step < PROXY_CHECK_AFTER_FAILURES; step += 1) {
      await failOnce()
    }
    expect(failoverProxy).toHaveBeenCalledTimes(1)
    const starts = startListener.mock.calls.length

    // No wait: the backoff was cleared by the switch.
    await supervisor.sweep()
    await flush()
    expect(startListener.mock.calls.length).toBe(starts + 1)
  })

  it("records a dead proxy list without stopping the account", async () => {
    const { markProxyUnreachable, markStopped, failOnce } = setup("allDead")
    for (let step = 0; step < PROXY_CHECK_AFTER_FAILURES; step += 1) {
      await failOnce()
    }
    expect(markProxyUnreachable).toHaveBeenCalledWith(target)
    expect(markStopped).not.toHaveBeenCalled()
  })

  it("does nothing more for an account without proxies", async () => {
    const { markProxyUnreachable, failoverProxy, failOnce } = setup(null)
    for (let step = 0; step < PROXY_CHECK_AFTER_FAILURES; step += 1) {
      await failOnce()
    }
    expect(failoverProxy).toHaveBeenCalledTimes(1)
    expect(markProxyUnreachable).not.toHaveBeenCalled()
  })

  describe("a socket that breaks after it started", () => {
    const startLive = async (failover: ProxyFailoverStatus | null) => {
      const ctx = setup(failover)
      let handlers: Parameters<SupervisorDeps["startListener"]>[1] | undefined
      ctx.startListener.mockImplementation(((
        _auth: unknown,
        given: Parameters<SupervisorDeps["startListener"]>[1],
      ) => {
        handlers = given
        return Promise.resolve({ tiktokUserId: "111", stop: vi.fn() })
      }) as never)
      await ctx.supervisor.sweep()
      await flush()
      handlers?.onConnected?.()
      const fail = async () => {
        handlers?.onConnectionFailure?.(1006)
        await flush()
      }
      return { ...ctx, fail, connect: () => handlers?.onConnected?.() }
    }

    it("tests the proxies after three socket failures in a row", async () => {
      const { failoverProxy, fail } = await startLive("ok")
      await fail()
      await fail()
      expect(failoverProxy).not.toHaveBeenCalled()
      await fail()
      expect(failoverProxy).toHaveBeenCalledWith(target)
    })

    it("records a dead proxy list and keeps the account active", async () => {
      const { markProxyUnreachable, markStopped, fail } =
        await startLive("allDead")
      for (let step = 0; step < PROXY_CHECK_AFTER_FAILURES; step += 1) {
        await fail()
      }
      expect(markProxyUnreachable).toHaveBeenCalledWith(target)
      expect(markStopped).not.toHaveBeenCalled()
    })

    it("restarts the streak after a reconnect", async () => {
      const { failoverProxy, fail, connect } = await startLive("ok")
      await fail()
      await fail()
      connect()
      await fail()
      await fail()
      expect(failoverProxy).not.toHaveBeenCalled()
    })
  })
})
