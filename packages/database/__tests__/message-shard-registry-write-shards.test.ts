import { describe, expect, test, vi } from "vitest"
import {
  type MessageShardRecord,
  MessageShardRegistry,
} from "../src/sharding/message/registry"
import { workspaceShardIndex } from "../src/sharding/shared"

const record = (id: string): MessageShardRecord =>
  ({ id, isActive: true }) as MessageShardRecord

describe("MessageShardRegistry.findShardsForWrite", () => {
  test("answers every workspace from ONE registry read: the distinct shards `findShardForWrite` picks", async () => {
    const registry = new MessageShardRegistry({} as never)
    const active = [record("a"), record("b"), record("c")]
    const list = vi.spyOn(registry, "listActive").mockResolvedValue(active)
    const workspaceIds = ["11", "22", "33", "44", "55"]

    const writeShards = await registry.findShardsForWrite(
      workspaceIds,
      "5000ms",
    )

    expect(list).toHaveBeenCalledOnce()
    expect(list).toHaveBeenCalledWith("5000ms")
    expect(writeShards.map((shard) => shard.id).sort()).toEqual(
      [
        ...new Set(
          workspaceIds.map(
            (id) => active[workspaceShardIndex(id, active.length)]?.id,
          ),
        ),
      ].sort(),
    )
  })

  test("is empty while no shard is active", async () => {
    const registry = new MessageShardRegistry({} as never)
    vi.spyOn(registry, "listActive").mockResolvedValue([])

    expect(await registry.findShardsForWrite(["11", "22"])).toEqual([])
  })

  test("a registry read under a timeout sets it in its own transaction first", async () => {
    const statements: unknown[] = []
    const tx = {
      execute: vi.fn((query: unknown) => {
        statements.push(query)
        return Promise.resolve({ rows: [] })
      }),
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: () => Promise.resolve([]) }),
        }),
      }),
    }
    const mainDb = {
      transaction: vi.fn((work: (client: typeof tx) => unknown) => work(tx)),
    }

    await new MessageShardRegistry(mainDb as never).listActive("5000ms")

    expect(mainDb.transaction).toHaveBeenCalledOnce()
    expect(tx.execute).toHaveBeenCalledOnce()
  })
})
