// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.updateEntityStatus / ads.getEntityRecommendations and their builder
// twins (stage 1 PR 7): who may call them and that both paths call the same
// service with the caller's workspace. The oRPC builder and the gates are
// faked so each procedure's chain is read back; the services are covered in
// packages/business/__tests__/ads-entity-status.test.ts.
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
  mocks: {
    updateAdsEntityStatus: vi.fn(),
    getAdsEntityRecommendations: vi.fn(),
  },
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
vi.mock("@chatbotx.io/business", () => {
  const schema = { meta: () => schema, extend: () => schema }
  return {
    updateAdsEntityStatus: mocks.updateAdsEntityStatus,
    getAdsEntityRecommendations: mocks.getAdsEntityRecommendations,
    updateEntityStatusInputSchema: schema,
    updateEntityStatusOutputSchema: schema,
    getEntityRecommendationsInputSchema: schema,
    getEntityRecommendationsOutputSchema: schema,
  }
})

await import("@/features/ads/api/entity-management")
await import("@/features/ads/api/public-entity-management")

const find = (api: Procedure["api"], suffix: string) => {
  const procedure = procedures.find(
    (candidate) => candidate.api === api && candidate.path.endsWith(suffix),
  )
  if (!procedure) {
    throw new Error(`${api} ${suffix} not registered`)
  }
  return procedure
}

beforeEach(() => {
  mocks.updateAdsEntityStatus.mockReset().mockResolvedValue({ results: [] })
  mocks.getAdsEntityRecommendations
    .mockReset()
    .mockResolvedValue({ results: [] })
})

const statusInput = {
  network: "meta",
  level: "ad",
  ids: ["11"],
  status: "active",
}

describe("permissions", () => {
  test("turning on or off needs the member permission ads; advice is a report read", () => {
    const status = find("private", "/ads/entities/status")
    expect(status.method).toBe("PATCH")
    expect(status.gates).toEqual([
      { kind: "authorized" },
      { kind: "permission", key: "ads" },
    ])
    expect(find("private", "/ads/entities/recommendations").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
  })

  test("the public operations need the ads scope (not adsAdmin); the change is not a GET, so a read-only token is refused", () => {
    const status = find("public", "/v1/ads/entities/status")
    expect(status).toMatchObject({ method: "PATCH", scope: "ads" })
    expect(find("public", "/v1/ads/entities/recommendations")).toMatchObject({
      method: "GET",
      scope: "ads",
    })
  })
})

describe("one service for both paths", () => {
  test("the builder passes the member for the audit; the token path takes the workspace from the token", async () => {
    await find("private", "/ads/entities/status").handler?.({
      input: { ...statusInput, workspaceId: "7" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.updateAdsEntityStatus).toHaveBeenLastCalledWith(
      { ...statusInput, workspaceId: "7" },
      { userId: "u1" },
    )

    await find("public", "/v1/ads/entities/status").handler?.({
      input: { ...statusInput, workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    // A workspace in the body never wins over the token's.
    expect(mocks.updateAdsEntityStatus).toHaveBeenLastCalledWith({
      ...statusInput,
      workspaceId: "7",
    })

    await find("public", "/v1/ads/entities/recommendations").handler?.({
      input: { network: "meta", level: "ad", ids: ["11"] },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.getAdsEntityRecommendations).toHaveBeenLastCalledWith({
      network: "meta",
      level: "ad",
      ids: ["11"],
      workspaceId: "7",
    })
  })
})
