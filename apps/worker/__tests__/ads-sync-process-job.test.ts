import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  discover: vi.fn().mockResolvedValue(true),
  runInventory: vi.fn().mockResolvedValue(true),
  runChangePoll: vi.fn().mockResolvedValue(true),
}))

vi.mock("@chatbotx.io/business/ads-sync", () => ({
  adsSyncService: {
    discover: mocks.discover,
    runInventory: mocks.runInventory,
    runChangePoll: mocks.runChangePoll,
  },
}))

const { processAdsSyncJob } = await import("../src/ads-sync/process-job")

beforeEach(() => {
  mocks.discover.mockClear()
  mocks.runInventory.mockClear()
  mocks.runChangePoll.mockClear()
})

describe("processAdsSyncJob", () => {
  test("an inventory job hands the queued pass token to the service, which only runs that pass", async () => {
    await processAdsSyncJob({
      type: "inventory",
      data: {
        workspaceId: "w1",
        advertisingAccountId: "42",
        queueToken: "tok",
      },
    })

    expect(mocks.runInventory).toHaveBeenCalledWith({
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "tok",
    })
  })

  test("a change poll job hands the queued poll token to the service, which only runs that poll", async () => {
    await processAdsSyncJob({
      type: "changes",
      data: {
        workspaceId: "w1",
        advertisingAccountId: "42",
        queueToken: "tok",
      },
    })

    expect(mocks.runChangePoll).toHaveBeenCalledWith({
      workspaceId: "w1",
      advertisingAccountId: "42",
      queueToken: "tok",
    })
    expect(mocks.runInventory).not.toHaveBeenCalled()
  })

  test("a discovery job hands the workspace's token over", async () => {
    await processAdsSyncJob({
      type: "discover",
      data: { workspaceId: "w1", token: "tok" },
    })

    expect(mocks.discover).toHaveBeenCalledWith({
      workspaceId: "w1",
      token: "tok",
    })
  })

  test("a job type this build does not know is a permanent failure that BullMQ must not retry", async () => {
    await expect(
      processAdsSyncJob({ type: "other", data: {} } as never),
    ).rejects.toMatchObject({ name: "UnrecoverableError" })
  })
})
