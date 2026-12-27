// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.listCampaignTree and its builder twin (Stage 3 PR 2): who may call them
// and that both paths call the same service with the caller's workspace. The
// oRPC builder and the gates are faked so each procedure's chain is read back;
// the service is covered in packages/business/__tests__/ads-campaign-tree.test.ts.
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
  mocks: { list: vi.fn() },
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
vi.mock("@chatbotx.io/business/ads-campaign-tree", () => ({
  adsCampaignTreeService: { list: mocks.list },
}))

await import("@/features/ads/api/campaign-tree")
await import("@/features/ads/api/public-campaign-tree")

const find = (api: Procedure["api"]) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api && candidate.path.endsWith("/ads/campaign-tree"),
  )
  if (!procedure) {
    throw new Error(`${api} campaign-tree not registered`)
  }
  return procedure
}

beforeEach(() => {
  mocks.list.mockReset().mockResolvedValue({ rows: [] })
})

describe("permissions", () => {
  test("the builder list is a report read: a member with ads or analytics", () => {
    const procedure = find("private")

    expect(procedure.method).toBe("GET")
    expect(procedure.gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
  })

  test("the public list is a GET with the ads scope, so a read-only token works and adsAdmin is not needed", () => {
    const procedure = find("public")

    expect(procedure.method).toBe("GET")
    expect(procedure.path).toBe("/v1/ads/campaign-tree")
    expect(procedure.scope).toBe("ads")
  })
})

describe("both paths call the same service for the caller's workspace", () => {
  test("the builder twin uses the workspace of its (gated) input", async () => {
    await find("private").handler?.({
      input: { workspaceId: "w1", level: "adSet", parentId: "5" },
      context: {},
    })

    expect(mocks.list).toHaveBeenCalledWith({
      workspaceId: "w1",
      level: "adSet",
      parentId: "5",
    })
  })

  test("the public procedure uses the token's workspace, never one from the input", async () => {
    await find("public").handler?.({
      input: { level: "campaign", workspaceId: "someone-else" },
      context: { workspace: { id: "w1" } },
    })

    expect(mocks.list).toHaveBeenCalledWith({
      level: "campaign",
      workspaceId: "w1",
    })
  })
})
