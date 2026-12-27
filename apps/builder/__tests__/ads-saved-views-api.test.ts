// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.listSavedViews / saveView / deleteSavedView and their builder twins
// (Stage 3 PR 3): who may call them, and that both paths call the same
// service with the caller's workspace and the actor the auth gives (a member
// with their `ads` key, or a token that is no member). The oRPC builder and
// the gates are faked so each procedure's chain is read back; the rules
// themselves are covered on a real database in
// packages/business/__tests__/integration/ads-saved-view-db.test.ts.
type Gate =
  | { kind: "authorized" }
  | { kind: "permission"; key: string }
  | { kind: "adsRead" }

type Procedure = {
  api: "private" | "public"
  method: string
  path: string
  scope?: string
  gates: Gate[]
  handler?: (args: {
    input: Record<string, unknown>
    context: Record<string, unknown>
  }) => Promise<unknown>
}

const { procedures, mocks } = vi.hoisted(() => ({
  procedures: [] as Procedure[],
  mocks: { list: vi.fn(), save: vi.fn(), delete: vi.fn() },
}))

const chainFor = (procedure: Procedure) => {
  procedures.push(procedure)
  const chain = {
    input: () => chain,
    output: () => chain,
    errors: () => chain,
    use: (gate: Gate) => {
      procedure.gates.push(gate)
      return chain
    },
    handler: (handler: Procedure["handler"]) => {
      procedure.handler = handler
      return chain
    },
  }
  return chain
}

vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { kind: "authorized" },
  workspacePermissionMiddleware: (key: string) => ({ kind: "permission", key }),
  workspaceAdsReadMiddleware: { kind: "adsRead" },
}))
vi.mock("@/orpc", () => ({
  authorizedAPI: {
    route: (config: { method: string; path: string }) =>
      chainFor({ api: "private", ...config, gates: [] }),
  },
  workspaceTokenAuthAPIForScope: (scope: string) => ({
    route: (config: { method: string; path: string }) =>
      chainFor({ api: "public", ...config, scope, gates: [] }),
  }),
}))
vi.mock("@chatbotx.io/business/ads-saved-view", () => ({
  adsSavedViewService: mocks,
}))

await import("@/features/ads/api/saved-views")
await import("@/features/ads/api/public-saved-views")

const find = (api: Procedure["api"], method: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api &&
      candidate.method === method &&
      candidate.path.includes("/ads/saved-views"),
  )
  if (!procedure) {
    throw new Error(`${api} ${method} saved-views not registered`)
  }
  return procedure
}

const member = (permissions: Record<string, boolean>) => ({
  user: { id: "u1" },
  workspace: { id: "w1" },
  workspaceMember: { permissions },
})

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset().mockResolvedValue({})
  }
})

describe("permissions", () => {
  test("every builder procedure needs only the right to read Ads: keeping a personal view is a personal setting, the service refuses a shared one without `ads`", () => {
    for (const method of ["GET", "POST", "DELETE"]) {
      expect(find("private", method).gates).toEqual([
        { kind: "authorized" },
        { kind: "adsRead" },
      ])
    }
  })

  test("the public procedures use the ads scope; the write ones are POST and DELETE, which a read-only token cannot call", () => {
    expect(
      ["GET", "POST", "DELETE"].map((method) => {
        const procedure = find("public", method)
        return [procedure.method, procedure.path, procedure.scope]
      }),
    ).toEqual([
      ["GET", "/v1/ads/saved-views", "ads"],
      ["POST", "/v1/ads/saved-views", "ads"],
      ["DELETE", "/v1/ads/saved-views/{id}", "ads"],
    ])
  })
})

describe("the actor each path gives the service", () => {
  test("a member with the `ads` key manages shared views, one with only `analytics` does not", async () => {
    const input = { workspaceId: "w1", page: 1, perPage: 50 }
    await find("private", "GET").handler?.({
      input,
      context: member({ ads: true }),
    })
    await find("private", "GET").handler?.({
      input,
      context: member({ analytics: true }),
    })
    await find("private", "GET").handler?.({
      input,
      context: member({ superAdmin: true }),
    })

    expect(mocks.list.mock.calls.map(([, actor]) => actor)).toEqual([
      { userId: "u1", canManageAds: true },
      { userId: "u1", canManageAds: false },
      { userId: "u1", canManageAds: true },
    ])
  })

  test("the builder twin of each write uses the gated workspace and the member as the actor", async () => {
    const context = member({ ads: true })
    await find("private", "POST").handler?.({
      input: { workspaceId: "w1", name: "A", visibility: "personal" },
      context,
    })
    await find("private", "DELETE").handler?.({
      input: { workspaceId: "w1", id: "5" },
      context,
    })

    const actor = { userId: "u1", canManageAds: true }
    expect(mocks.save).toHaveBeenCalledWith(
      { workspaceId: "w1", name: "A", visibility: "personal" },
      actor,
    )
    expect(mocks.delete).toHaveBeenCalledWith(
      { workspaceId: "w1", id: "5" },
      actor,
    )
  })

  test("a token is no member: it has no user, a full token manages shared views, a read-only one does not", async () => {
    const input = { page: 1, perPage: 50, workspaceId: "someone-else" }
    await find("public", "GET").handler?.({
      input,
      context: { workspace: { id: "w1" }, apiToken: { permission: "full" } },
    })
    await find("public", "GET").handler?.({
      input,
      context: {
        workspace: { id: "w1" },
        apiToken: { permission: "read_only" },
      },
    })

    expect(mocks.list.mock.calls).toEqual([
      [
        { page: 1, perPage: 50, workspaceId: "w1" },
        { userId: null, canManageAds: true },
      ],
      [
        { page: 1, perPage: 50, workspaceId: "w1" },
        { userId: null, canManageAds: false },
      ],
    ])
  })
})
