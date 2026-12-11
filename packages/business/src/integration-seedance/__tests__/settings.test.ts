import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  existing: null as null | Record<string, unknown>,
  set: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => {
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: async () => (state.existing ? [state.existing] : []),
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => {
        state.set(values)
        return {
          where: () => ({
            returning: async () => [{ id: "row-1", ...(values as object) }],
          }),
        }
      },
    }),
  }
  return {
    and: (...parts: unknown[]) => parts,
    db: {
      ...tx,
      transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    },
    eq: (a: unknown, b: unknown) => [a, b],
  }
})
vi.mock("../../audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(),
}))

const { integrationSeedanceService } = await import("../service")

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "row-1",
  model: "dreamina-seedance-2-0-260128",
  resolution: "1080p",
  watermark: false,
  ...overrides,
})

describe("integrationSeedanceService.updateSettings", () => {
  beforeEach(() => {
    state.set.mockReset()
    state.existing = row()
  })

  test("saves a resolution the model makes, keeping what was not sent", async () => {
    await integrationSeedanceService.updateSettings({
      resolution: "480p",
      workspaceId: "ws-1",
    })
    expect(state.set).toHaveBeenCalledWith({
      model: "dreamina-seedance-2-0-260128",
      resolution: "480p",
      watermark: false,
    })
  })

  test("refuses a resolution the model lacks (422) and writes nothing", async () => {
    state.existing = row({
      model: "dreamina-seedance-2-0-fast-260128",
      resolution: "720p",
    })
    await expect(
      integrationSeedanceService.updateSettings({
        resolution: "1080p",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    expect(state.set).not.toHaveBeenCalled()
  })

  test("a model change re-checks the saved resolution against the new model", async () => {
    await expect(
      integrationSeedanceService.updateSettings({
        model: "dreamina-seedance-2-5-flash-261115",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    await integrationSeedanceService.updateSettings({
      model: "dreamina-seedance-2-5-flash-261115",
      resolution: "720p",
      workspaceId: "ws-1",
    })
    expect(state.set).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "dreamina-seedance-2-5-flash-261115",
        resolution: "720p",
      }),
    )
  })

  test("an unknown model, a value that is no resolution, or no connection is refused", async () => {
    await expect(
      integrationSeedanceService.updateSettings({
        model: "nope",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    await expect(
      integrationSeedanceService.updateSettings({
        resolution: "8k",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    state.existing = null
    await expect(
      integrationSeedanceService.updateSettings({
        resolution: "480p",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})
