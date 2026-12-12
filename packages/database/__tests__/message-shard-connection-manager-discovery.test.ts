import { beforeEach, describe, expect, test, vi } from "vitest"

const pools = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn() }))

vi.mock("../src/sharding/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sharding/shared")>()),
  createShardPool: () => ({ query: pools.query, end: pools.end }),
  createReadShardPool: () => null,
}))
vi.mock("../src/sharding/message/client", () => ({
  createMessageShardClient: (pool: unknown) => ({ pool }),
}))

const { MessageShardConnectionManager } = await import(
  "../src/sharding/message/connection-manager"
)

const shard = (id: string) => ({ id, name: id }) as never

const setup = (registered: string[], writeShards: Record<string, string>) => {
  const registry = {
    listAll: vi.fn(() => Promise.resolve(registered.map(shard))),
    findShardsForWrite: vi.fn((workspaceIds: string[]) =>
      Promise.resolve(
        [...new Set(workspaceIds.map((id) => writeShards[id] ?? ""))].map(
          shard,
        ),
      ),
    ),
  }
  const manager = new MessageShardConnectionManager(
    {} as never,
    registry as never,
  )
  const clients = new Map<string, object>()
  const getShardClient = vi
    .spyOn(manager, "getShardClient")
    .mockImplementation((s) => {
      const id = (s as { id: string }).id
      if (!clients.has(id)) {
        clients.set(id, { id })
      }
      return Promise.resolve(clients.get(id) as never)
    })
  return { clients, getShardClient, manager, registry }
}

describe("MessageShardConnectionManager.discoverReadableShardsForWorkspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a write shard already in the registered list is reported once, from one registry read for every workspace", async () => {
    const { manager, registry } = setup(["a", "b"], {
      w1: "a",
      w2: "b",
      w3: "a",
    })

    const found = await manager.discoverReadableShardsForWorkspaces(
      ["w1", "w2", "w3"],
      "5000ms",
    )

    expect(found.readable.map((entry) => entry.shard.id)).toEqual(["a", "b"])
    expect(found.unavailable).toEqual([])
    expect(registry.listAll).toHaveBeenCalledWith("5000ms")
    expect(registry.findShardsForWrite).toHaveBeenCalledOnce()
    expect(registry.findShardsForWrite).toHaveBeenCalledWith(
      ["w1", "w2", "w3"],
      "5000ms",
    )
  })

  test("a shard activated after the cached list is added once", async () => {
    const { manager } = setup(["a"], { w1: "a", w2: "new", w3: "new" })

    const found = await manager.discoverReadableShardsForWorkspaces([
      "w1",
      "w2",
      "w3",
    ])

    expect(found.readable.map((entry) => entry.shard.id)).toEqual(["a", "new"])
  })

  test("a registered shard that failed is reported unavailable only, even when it later answers as a write shard", async () => {
    const { getShardClient, manager } = setup(["a", "b"], { w1: "a", w2: "b" })
    const answer = getShardClient.getMockImplementation()
    getShardClient.mockImplementationOnce((s) =>
      (s as { id: string }).id === "a"
        ? (answer?.(s as never) as never)
        : Promise.reject(new Error("b is down")),
    )
    getShardClient.mockImplementationOnce((s) =>
      Promise.reject(
        new Error(`unexpected second attempt for ${(s as { id: string }).id}`),
      ),
    )

    const found = await manager.discoverReadableShardsForWorkspaces([
      "w1",
      "w2",
    ])

    expect(found.unavailable.map((entry) => entry.shard.id)).toEqual(["b"])
    expect(found.readable.map((entry) => entry.shard.id)).toEqual(["a"])
    expect(
      getShardClient.mock.calls.filter(
        ([s]) => (s as { id: string }).id === "b",
      ),
    ).toHaveLength(1)
  })
})

describe("MessageShardConnectionManager cold pool health check", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pools.end.mockResolvedValue(undefined)
  })

  test("runs under a client-side query timeout when the caller gives a statement timeout", async () => {
    pools.query.mockResolvedValue({ rows: [] })
    const manager = new MessageShardConnectionManager({} as never, {} as never)

    await manager.getShardClient({ id: "cold" } as never, "5s")

    expect(pools.query).toHaveBeenCalledWith({
      query_timeout: 5000,
      text: "SELECT 1",
    })
  })

  test("a health query that never answers fails the check with the shard's error, and closes the pool", async () => {
    pools.query.mockRejectedValue(new Error("Query read timeout"))
    const manager = new MessageShardConnectionManager({} as never, {} as never)

    await expect(
      manager.getShardClient({ id: "stalled" } as never, "5s"),
    ).rejects.toThrow("Shard stalled health check failed")
    expect(pools.end).toHaveBeenCalled()
  })

  test("has no query timeout when the caller gives none", async () => {
    pools.query.mockResolvedValue({ rows: [] })
    const manager = new MessageShardConnectionManager({} as never, {} as never)

    await manager.getShardClient({ id: "plain" } as never)

    expect(pools.query).toHaveBeenCalledWith("SELECT 1")
  })

  test("a timed caller joining a cold connection started without a timeout gives up after its own", async () => {
    // The first (untimed) health check never answers.
    pools.query.mockReturnValue(new Promise(() => undefined))
    const manager = new MessageShardConnectionManager({} as never, {} as never)
    manager.getShardClient({ id: "slow" } as never).catch(() => undefined)

    await expect(
      manager.getShardClient({ id: "slow" } as never, "50ms"),
    ).rejects.toThrow("connection did not complete within 50ms")
  })
})
