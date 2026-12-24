import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ChannelHealthReading } from "../schema"

const mocks = vi.hoisted(() => ({
  findByIdOrFail: vi.fn(),
  renameWithIntegration: vi.fn(),
  findContactCount: vi.fn(),
  getOrRevalidate: vi.fn(),
}))

vi.mock("../../inbox/service", () => ({
  inboxService: { findByIdOrFail: mocks.findByIdOrFail },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  inboxRepository: {
    renameWithIntegration: mocks.renameWithIntegration,
    findContactCount: mocks.findContactCount,
  },
  isRenamableChannel: (channel: string) => channel !== "smtp",
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  },
}))
vi.mock("../../swr-cache", () => ({
  getOrRevalidate: mocks.getOrRevalidate,
}))

const { channelHealthService } = await import("../service")

const reading = (syncName: string | null): ChannelHealthReading => ({
  source: "live",
  account: {
    name: syncName ?? "Stored",
    externalId: "page-1",
    username: null,
    avatarUrl: null,
    profileUrl: null,
  },
  items: [{ key: "token", status: "ok", value: null, detail: null }],
  error: null,
  syncName,
})

const request = { workspaceId: "1", inboxId: "11" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getOrRevalidate.mockImplementation(
    ({ fetch }: { fetch: () => Promise<unknown> }) => fetch(),
  )
  mocks.findContactCount.mockResolvedValue(352)
  mocks.findByIdOrFail.mockResolvedValue({
    id: "11",
    workspaceId: "1",
    channel: "messenger",
    name: "Old Page",
  })
})

describe("channelHealthService", () => {
  test("get is served through the cache and never exposes syncName", async () => {
    const read = vi.fn().mockResolvedValue(reading("New Page"))

    const health = await channelHealthService.get({ ...request, read })

    expect(mocks.getOrRevalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "channel-health:v2:11",
        staleAfterSeconds: 600,
      }),
    )
    expect(health).toMatchObject({ inboxId: "11", channel: "messenger" })
    expect(health).not.toHaveProperty("syncName")
    // The contact total is added on every read, never taken from the cache,
    // and rows come back in display order (checks before facts).
    expect(health.items.map((entry) => entry.key)).toEqual([
      "token",
      "totalContacts",
    ])
    expect(health.items[1]).toEqual({
      key: "totalContacts",
      status: null,
      value: "352",
      detail: null,
    })
    expect(mocks.renameWithIntegration).not.toHaveBeenCalled()
  })

  test("refreshInfo stores a changed name and force-writes the fresh read", async () => {
    const read = vi.fn().mockResolvedValue(reading("New Page"))

    await channelHealthService.refreshInfo({ ...request, read })

    expect(mocks.renameWithIntegration).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxId: "11",
      channel: "messenger",
      name: "New Page",
    })
    expect(mocks.getOrRevalidate).toHaveBeenCalledWith(
      expect.objectContaining({ forceRefresh: true }),
    )
  })

  test("refreshInfo reads, renames and caches inside one per-inbox lock", async () => {
    const order: string[] = []
    const { distributedLock } = await import("@chatbotx.io/redis")
    const spy = vi
      .spyOn(distributedLock, "runExclusive")
      .mockImplementation(async ({ key, fn }) => {
        order.push(`lock:${key}`)
        const result = await fn()
        order.push("unlock")
        return result
      })
    mocks.renameWithIntegration.mockImplementation(() => {
      order.push("rename")
      return Promise.resolve()
    })
    mocks.getOrRevalidate.mockImplementation(
      ({ fetch }: { fetch: () => Promise<unknown> }) => {
        order.push("cache")
        return fetch()
      },
    )

    await channelHealthService.refreshInfo({
      ...request,
      read: vi.fn().mockResolvedValue(reading("New Page")),
    })

    expect(order).toEqual([
      "lock:lock:channel-health-refresh:11",
      "rename",
      "cache",
      "unlock",
    ])
    spy.mockRestore()
  })

  test("refreshInfo leaves the name alone when unchanged, unknown, or not renamable", async () => {
    await channelHealthService.refreshInfo({
      ...request,
      read: vi.fn().mockResolvedValue(reading("Old Page")),
    })
    await channelHealthService.refreshInfo({
      ...request,
      read: vi.fn().mockResolvedValue(reading(null)),
    })
    mocks.findByIdOrFail.mockResolvedValue({
      id: "11",
      workspaceId: "1",
      channel: "smtp",
      name: "Old",
    })
    await channelHealthService.refreshInfo({
      ...request,
      read: vi.fn().mockResolvedValue(reading("New")),
    })

    expect(mocks.renameWithIntegration).not.toHaveBeenCalled()
  })
})
