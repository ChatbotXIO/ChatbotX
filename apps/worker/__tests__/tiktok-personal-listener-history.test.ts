import { describe, expect, it, vi } from "vitest"
import {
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

/** A supervisor whose socket connects when `connect()` is called. */
const setup = () => {
  let connect: () => void = () => undefined
  const listRuns = vi.fn(async () => [{ id: "run-1", integrationId: "int-1" }])
  let finishSync: () => void = () => undefined
  const sync = vi.fn(
    (_input: Parameters<NonNullable<SupervisorDeps["history"]>["sync"]>[0]) =>
      new Promise<void>((resolve) => {
        finishSync = resolve
      }),
  )
  const deps: SupervisorDeps = {
    owner: "me",
    capacity: 5,
    listTargets: vi.fn(async () => [target]),
    lease: {
      claim: vi.fn(async () => true),
      renew: vi.fn(async () => true),
      release: vi.fn(async () => true),
    },
    startListener: vi.fn((_auth, handlers) => {
      connect = () => handlers.onConnected?.()
      return Promise.resolve({ tiktokUserId: "111", stop: vi.fn() })
    }),
    isSessionError: () => false,
    enqueueMessage: vi.fn(async () => undefined),
    markListening: vi.fn(async () => undefined),
    markStopped: vi.fn(async () => undefined),
    history: { listRuns, sync },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
  const supervisor = new TiktokPersonalListenerSupervisor(deps)
  return {
    supervisor,
    listRuns,
    sync,
    connect: () => connect(),
    finishSync: () => finishSync(),
  }
}

describe("TikTok personal old message sync in the listener", () => {
  it("waits until the socket is connected", async () => {
    const { supervisor, listRuns, sync } = setup()
    await supervisor.sweep()
    await flush()
    await supervisor.sweep()
    expect(listRuns).not.toHaveBeenCalled()
    expect(sync).not.toHaveBeenCalled()
  })

  it("drives the run of a connected account, one at a time", async () => {
    const { supervisor, listRuns, sync, connect, finishSync } = setup()
    await supervisor.sweep()
    await flush()
    connect()
    await supervisor.sweep()
    expect(listRuns).toHaveBeenCalledWith(["int-1"])
    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync.mock.calls[0]?.[0]).toMatchObject({
      runId: "run-1",
      target: { id: "int-1" },
    })

    // Still running: the next sweep does not start a second one.
    await supervisor.sweep()
    expect(sync).toHaveBeenCalledTimes(1)

    finishSync()
    await flush()
    await supervisor.sweep()
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it("reports the account as no longer held once the listener stops", async () => {
    const { supervisor, sync, connect } = setup()
    await supervisor.sweep()
    await flush()
    connect()
    await supervisor.sweep()
    const input = sync.mock.calls[0]?.[0]
    expect(input?.isHeld()).toBe(true)
    await supervisor.stop()
    expect(input?.isHeld()).toBe(false)
  })
})
