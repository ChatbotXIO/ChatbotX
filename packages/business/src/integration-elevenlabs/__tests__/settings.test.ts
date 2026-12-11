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
    db: {
      ...tx,
      transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    },
    eq: (a: unknown, b: unknown) => [a, b],
  }
})
vi.mock("../../audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheKeys: vi.fn(),
  withCache: vi.fn(),
}))

const { integrationElevenLabsService } = await import("../service")

beforeEach(() => {
  state.set.mockReset()
  state.existing = { id: "row-1", model: "eleven_flash_v2_5" }
})

describe("integrationElevenLabsService.updateSettings", () => {
  test.each(["eleven_flash_v2_5", "eleven_v3"])("saves %s", async (model) => {
    await integrationElevenLabsService.updateSettings({
      model,
      workspaceId: "ws-1",
    })
    expect(state.set).toHaveBeenCalledWith({ model })
  })

  test("refuses a model that does not read Vietnamese, or an unknown one, without writing", async () => {
    for (const model of ["eleven_multilingual_v2", "nope"]) {
      await expect(
        integrationElevenLabsService.updateSettings({
          model,
          workspaceId: "ws-1",
        }),
      ).rejects.toMatchObject({ code: "validation", field: "model" })
    }
    expect(state.set).not.toHaveBeenCalled()
  })

  test("is 404 when ElevenLabs is not connected", async () => {
    state.existing = null
    await expect(
      integrationElevenLabsService.updateSettings({
        model: "eleven_v3",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
