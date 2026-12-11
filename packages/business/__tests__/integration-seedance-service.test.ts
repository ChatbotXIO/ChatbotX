import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => {
  const forUpdate = vi.fn()
  const set = vi.fn()
  const returning = vi.fn()
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: forUpdate }) }) }),
    update: () => ({
      set: (values: unknown) => {
        set(values)
        return { where: () => ({ returning }) }
      },
    }),
  }
  return {
    forUpdate,
    returning,
    set,
    transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: state.transaction },
  eq: vi.fn(),
}))
vi.mock("../src/base.service", () => ({
  BaseService: class {
    audit = vi.fn()
  },
}))

const { integrationSeedanceService } = await import(
  "../src/integration-seedance/service"
)

const MODEL = "dreamina-seedance-2-0-260128"

beforeEach(() => {
  vi.clearAllMocks()
  state.forUpdate.mockResolvedValue([
    { id: "s1", model: MODEL, resolution: "720p", watermark: true },
  ])
  state.returning.mockResolvedValue([{ id: "s1" }])
})

describe("integrationSeedanceService.updateSettings", () => {
  test("reads the row under a lock and merges a partial update onto the saved values", async () => {
    await integrationSeedanceService.updateSettings({
      resolution: "480p",
      workspaceId: "ws-1",
    })

    expect(state.transaction).toHaveBeenCalledTimes(1)
    expect(state.forUpdate).toHaveBeenCalledWith("update")
    expect(state.set).toHaveBeenCalledWith({
      model: MODEL,
      resolution: "480p",
      watermark: true,
    })
  })

  test("an unknown resolution is refused before anything is written", async () => {
    await expect(
      integrationSeedanceService.updateSettings({
        resolution: "bogus",
        workspaceId: "ws-1",
      }),
    ).rejects.toBeDefined()
    expect(state.set).not.toHaveBeenCalled()
  })

  test("an unconnected workspace is not found", async () => {
    state.forUpdate.mockResolvedValue([])
    await expect(
      integrationSeedanceService.updateSettings({ workspaceId: "ws-1" }),
    ).rejects.toBeDefined()
    expect(state.set).not.toHaveBeenCalled()
  })
})
