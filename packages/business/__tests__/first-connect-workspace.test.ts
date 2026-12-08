import { beforeEach, expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({
  transaction: vi.fn(),
  compensate: vi.fn(),
  dispatch: vi.fn(),
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: m.transaction },
}))
vi.mock("@chatbotx.io/business/workspace", () => ({
  compensateWorkspaceQuotaConsumption: m.compensate,
}))
vi.mock("@chatbotx.io/business/template-install-dispatch", () => ({
  dispatchStagedInstalls: m.dispatch,
}))

import { withFirstConnectWorkspace } from "../src/connect-session/first-connect-workspace"

beforeEach(() => vi.resetAllMocks())

test("commits workspace and session together before dispatch", async () => {
  const tx = { id: "tx" }
  let committed = false
  m.transaction.mockImplementation(async (callback) => {
    const result = await callback(tx)
    committed = true
    return result
  })
  m.dispatch.mockImplementation(() => {
    expect(committed).toBe(true)
  })
  const create = vi.fn(async () => ({ id: "workspace" }))
  const start = vi.fn(async () => "session")
  expect(await withFirstConnectWorkspace(create, start)).toBe("session")
  expect(create).toHaveBeenCalledWith(tx, { consumed: false })
  expect(start).toHaveBeenCalledWith({ id: "workspace" }, tx)
  expect(m.dispatch).toHaveBeenCalledWith("workspace")
  expect(m.compensate).not.toHaveBeenCalled()
})

test("rolls back and compensates a consumed seat when session creation fails", async () => {
  let committed = false
  m.transaction.mockImplementation(async (callback) => {
    const result = await callback({ id: "tx" })
    committed = true
    return result
  })
  const failure = new Error("session limit")
  await expect(
    withFirstConnectWorkspace(
      (_tx, quota) => {
        Object.assign(quota, {
          consumed: true,
          userId: "user",
          workspaceId: "workspace",
          teamMembersLiveIncrementedCount: 1,
        })
        return Promise.resolve({ id: "workspace" })
      },
      () => Promise.reject(failure),
    ),
  ).rejects.toBe(failure)
  expect(committed).toBe(false)
  expect(m.compensate).toHaveBeenCalledWith(
    expect.objectContaining({ consumed: true, userId: "user" }),
  )
  expect(m.dispatch).not.toHaveBeenCalled()
})
