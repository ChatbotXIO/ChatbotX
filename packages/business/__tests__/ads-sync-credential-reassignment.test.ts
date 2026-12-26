import { beforeEach, describe, expect, test, vi } from "vitest"

type MovedRow = {
  workspaceId: string
  previousCredentialId: string | null
  credentialId: string | null
  isUnplanned: boolean
}

const state = vi.hoisted(() => ({
  reconcileCredentials: vi.fn(),
  rediscovered: [] as string[],
  deleted: [] as string[][],
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInventoryRepository: {
    reconcileCredentials: state.reconcileCredentials,
  },
}))
vi.mock("../src/ads-sync/rediscovery", () => ({
  requestRediscoveryAfterChange: (workspaceId: string) => {
    state.rediscovered.push(workspaceId)
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    delete: (keys: string[]) => {
      state.deleted.push(keys)
      return Promise.resolve()
    },
  },
}))

const { reassignSyncCredentials, reconcileSyncCredentials } = await import(
  "../src/ads-sync/credential-reassignment"
)

const movedRows = (count: number, overrides: Partial<MovedRow> = {}) =>
  Array.from(
    { length: count },
    (_, index): MovedRow => ({
      workspaceId: `w${index % 2}`,
      previousCredentialId: "own-1",
      credentialId: "platform-1",
      isUnplanned: false,
      ...overrides,
    }),
  )

beforeEach(() => {
  state.reconcileCredentials.mockReset()
  state.rediscovered = []
  state.deleted = []
})

describe("reconcileSyncCredentials", () => {
  test("a short batch (rows skipped by SKIP LOCKED) is not completion: batches continue until one moves nothing", async () => {
    state.reconcileCredentials
      .mockResolvedValueOnce(movedRows(3))
      .mockResolvedValueOnce(movedRows(2))
      .mockResolvedValueOnce([])
    const moved = await reconcileSyncCredentials({
      network: "google",
      credentialOwnerId: "owner-1",
      maxBatches: 10,
    })
    expect(moved).toBe(5)
    expect(state.reconcileCredentials).toHaveBeenCalledTimes(3)
    expect(state.reconcileCredentials).toHaveBeenCalledWith({
      network: "google",
      credentialType: "googleAds",
      credentialOwnerId: "owner-1",
      limit: 1000,
    })
    expect(state.deleted[0]).toEqual([
      "ads:sync:consumers:google:own-1",
      "ads:sync:consumers:google:platform-1",
    ])
  })

  test("stops at the batch cap and leaves the rest to the sweep", async () => {
    state.reconcileCredentials.mockResolvedValue(movedRows(1))
    await reconcileSyncCredentials({
      network: "meta",
      credentialOwnerId: null,
      maxBatches: 2,
    })
    expect(state.reconcileCredentials).toHaveBeenCalledTimes(2)
  })

  test("asks a new plan only for the workspaces with a moved account that waits with no cadence, once each", async () => {
    state.reconcileCredentials
      .mockResolvedValueOnce([
        ...movedRows(2, { workspaceId: "w-parked", isUnplanned: true }),
        ...movedRows(1, { workspaceId: "w-planned" }),
      ])
      .mockResolvedValueOnce([])
    await reconcileSyncCredentials({
      network: "tiktok",
      credentialOwnerId: null,
      maxBatches: 5,
    })
    expect(state.rediscovered).toEqual(["w-parked"])
  })

  test("an account that leaves every credential drops only the one it left", async () => {
    state.reconcileCredentials
      .mockResolvedValueOnce(movedRows(1, { credentialId: null }))
      .mockResolvedValueOnce([])
    await reconcileSyncCredentials({
      network: "meta",
      credentialOwnerId: null,
      maxBatches: 5,
    })
    expect(state.deleted).toEqual([["ads:sync:consumers:meta:own-1"]])
  })
})

describe("reassignSyncCredentials", () => {
  test("a credential the ad sync does not read with changes nothing", async () => {
    await reassignSyncCredentials({
      credentialType: "whatsapp",
      credentialOwnerId: null,
    })
    expect(state.reconcileCredentials).not.toHaveBeenCalled()
  })

  test("reconciles the owner's workspaces of the credential's network", async () => {
    state.reconcileCredentials.mockResolvedValueOnce([])
    await reassignSyncCredentials({
      credentialType: "messenger",
      credentialOwnerId: "owner-1",
    })
    expect(state.reconcileCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        network: "meta",
        credentialType: "messenger",
        credentialOwnerId: "owner-1",
      }),
    )
  })

  test("a failure never breaks the credential save: it is logged and the sweep continues it", async () => {
    state.reconcileCredentials.mockRejectedValue(new Error("down"))
    await expect(
      reassignSyncCredentials({
        credentialType: "tiktokAds",
        credentialOwnerId: null,
      }),
    ).resolves.toBeUndefined()
  })
})
