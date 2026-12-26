import { describe, expect, it, vi } from "vitest"
import {
  LEASE_TTL_SECONDS,
  type SupervisorDeps,
  TiktokPersonalListenerSupervisor,
} from "../src/tiktok-personal/listener-supervisor"

const target = {
  id: "int-1",
  workspaceId: "ws-1",
  tiktokUserId: "111",
  auth: { session: { iv: "a", tag: "b" } },
} as unknown as Awaited<ReturnType<SupervisorDeps["listTargets"]>>[number]

const flush = () => new Promise((resolve) => setImmediate(resolve))

const setup = () => {
  let clock = 1_000_000
  const stopListener = vi.fn()
  const listTargets = vi.fn(async () => [target])
  const renew = vi.fn(async () => true)
  const deps: SupervisorDeps = {
    owner: "me",
    capacity: 5,
    listTargets,
    lease: {
      claim: vi.fn(async () => true),
      renew,
      release: vi.fn(async () => true),
    },
    startListener: vi.fn(async () => ({
      tiktokUserId: "111",
      stop: stopListener,
    })),
    isSessionError: () => false,
    enqueueMessage: vi.fn(async () => undefined),
    markListening: vi.fn(async () => undefined),
    markStopped: vi.fn(async () => undefined),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => clock,
  }
  const supervisor = new TiktokPersonalListenerSupervisor(deps)
  return {
    supervisor,
    deps,
    listTargets,
    renew,
    stopListener,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe("TikTok personal listener leases", () => {
  it("renews the lease even when reading the accounts fails", async () => {
    const { supervisor, listTargets, renew } = setup()
    await supervisor.sweep()
    await flush()
    expect(supervisor.heldIds()).toEqual(["int-1"])

    listTargets.mockRejectedValue(new Error("db down"))
    await supervisor.sweep()
    expect(renew).toHaveBeenCalledTimes(1)
    expect(supervisor.heldIds()).toEqual(["int-1"])
  })

  it("closes the socket when the lease cannot be renewed", async () => {
    const { supervisor, listTargets, renew, stopListener } = setup()
    await supervisor.sweep()
    await flush()

    listTargets.mockRejectedValue(new Error("db down"))
    renew.mockResolvedValue(false)
    await supervisor.sweep()
    expect(stopListener).toHaveBeenCalledTimes(1)
    expect(supervisor.heldIds()).toEqual([])
  })

  it("closes the socket before the lease runs out while a renewal hangs", async () => {
    const { supervisor, renew, stopListener, advance } = setup()
    await supervisor.sweep()
    await flush()

    renew.mockReturnValue(new Promise(() => undefined))
    supervisor.renewLeases().catch(() => undefined)
    advance(LEASE_TTL_SECONDS * 1000 - 10_000)
    supervisor.renewLeases().catch(() => undefined)
    expect(stopListener).toHaveBeenCalledTimes(1)
    expect(supervisor.heldIds()).toEqual([])
  })

  it("tells the listener when a message could not be queued, so it is retried", async () => {
    const { supervisor, deps } = setup()
    await supervisor.sweep()
    await flush()
    const startListener = deps.startListener as ReturnType<typeof vi.fn>
    const handlers = startListener.mock.calls[0]?.[1] as Parameters<
      SupervisorDeps["startListener"]
    >[1]
    const payload = { serverMessageId: "m-1" } as Parameters<
      SupervisorDeps["enqueueMessage"]
    >[1]

    await expect(handlers.onMessage(payload)).resolves.toBe(true)

    const enqueue = deps.enqueueMessage as ReturnType<typeof vi.fn>
    enqueue.mockRejectedValueOnce(new Error("redis down"))
    await expect(handlers.onMessage(payload)).resolves.toBe(false)
  })
})
