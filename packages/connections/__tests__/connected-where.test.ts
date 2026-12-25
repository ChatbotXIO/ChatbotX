// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByProviderAndSourceIdsAnyWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderAndSourceIdsAnyWorkspace:
      mocks.findByProviderAndSourceIdsAnyWorkspace,
  },
}))

const { activeConnectionScope, findConnectedWhere } = await import(
  "../src/connected-where"
)

const connection = (sourceId: string, workspaceId: string, status: string) => ({
  sourceId,
  workspaceId,
  status,
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe("activeConnectionScope", () => {
  test.each([
    ["connected", "ws-1", "this_workspace"],
    ["degraded", "ws-1", "this_workspace"],
    ["connected", "ws-2", "other_workspace"],
    ["needs_reauth", "ws-1", undefined],
    ["paused", "ws-2", undefined],
    ["disconnected", "ws-2", undefined],
  ])("a %s connection of %s is %s", (status, workspaceId, expected) => {
    expect(
      activeConnectionScope({ status, workspaceId } as never, "ws-1"),
    ).toBe(expected)
  })

  test("no connection is nowhere", () => {
    expect(activeConnectionScope(undefined, "ws-1")).toBeUndefined()
  })
})

describe("findConnectedWhere", () => {
  test("uses the picker's lookup, keeps the active-first row of each account and omits accounts connected nowhere", async () => {
    mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([
      connection("p1", "ws-1", "connected"),
      connection("p1", "ws-2", "disconnected"),
      connection("p2", "ws-2", "connected"),
      connection("p3", "ws-2", "disconnected"),
    ])

    const where = await findConnectedWhere({
      provider: "messenger",
      workspaceId: "ws-1",
      sourceIds: ["p1", "p2", "p3", "p4"],
    })

    expect(mocks.findByProviderAndSourceIdsAnyWorkspace).toHaveBeenCalledWith({
      provider: "messenger",
      sourceIds: ["p1", "p2", "p3", "p4"],
    })
    expect(Object.fromEntries(where)).toEqual({
      p1: "this_workspace",
      p2: "other_workspace",
    })
  })
})
