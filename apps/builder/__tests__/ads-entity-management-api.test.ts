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
    listAdsChanges: vi.fn(),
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
vi.mock("@chatbotx.io/business/ads-entity-management", () => ({
  updateAdsEntityStatus: mocks.updateAdsEntityStatus,
  getAdsEntityRecommendations: mocks.getAdsEntityRecommendations,
  listAdsChanges: mocks.listAdsChanges,
}))

import {
  getEntityRecommendationsInputSchema,
  updateEntityStatusInputSchema,
} from "@chatbotx.io/business/ads-entity-management/schema"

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
  mocks.listAdsChanges
    .mockReset()
    .mockResolvedValue({ changes: [], nextCursor: null })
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

describe("ads.listChanges", () => {
  test("a report read in the builder; the ads scope on the public API, a GET so a read-only token works", () => {
    expect(find("private", "/ads/changes").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    expect(find("public", "/v1/ads/changes")).toMatchObject({
      method: "GET",
      scope: "ads",
    })
  })

  test("both paths read the history of the caller's own workspace only", async () => {
    await find("private", "/ads/changes").handler?.({
      input: { workspaceId: "7", limit: 5 },
      context: {},
    })
    expect(mocks.listAdsChanges).toHaveBeenLastCalledWith({
      workspaceId: "7",
      limit: 5,
    })
    await find("public", "/v1/ads/changes").handler?.({
      input: { workspaceId: "999", limit: 5 },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.listAdsChanges).toHaveBeenLastCalledWith({
      workspaceId: "7",
      limit: 5,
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
      { via: "builder", userId: "u1" },
    )

    await find("public", "/v1/ads/entities/status").handler?.({
      input: { ...statusInput, workspaceId: "999" },
      context: {
        workspace: { id: "7" },
        apiCredentialId: "api-token:5",
        headers: new Headers({ "Idempotency-Key": " retry-1 " }),
      },
    })
    // A workspace in the body never wins over the token's; the token and the key reach the durable claim.
    expect(mocks.updateAdsEntityStatus).toHaveBeenLastCalledWith(
      { ...statusInput, workspaceId: "7" },
      { via: "token", credentialId: "api-token:5" },
      { idempotencyKey: "retry-1" },
    )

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

describe("Google and TikTok", () => {
  test.each([
    ["google", { ids: ["155~700123"], status: "active" }],
    ["tiktok", { ids: ["1790000000000001"], status: "paused" }],
  ])("%s is an accepted network for a status change and for advice", (network, change) => {
    expect(
      updateEntityStatusInputSchema.safeParse({
        workspaceId: "7",
        network,
        level: "ad",
        ...change,
      }).success,
    ).toBe(true)
    expect(
      getEntityRecommendationsInputSchema.safeParse({
        workspaceId: "7",
        network,
        level: "adSet",
        ids: change.ids,
      }).success,
    ).toBe(true)
  })

  test("a network that is not an ad network is refused", () => {
    expect(
      updateEntityStatusInputSchema.safeParse({
        workspaceId: "7",
        network: "bing",
        level: "ad",
        ids: ["1"],
        status: "active",
      }).success,
    ).toBe(false)
  })

  test("the token path sends TikTok's ad-level advice request to the service as is and returns its notSupported answer", async () => {
    const answer = {
      results: [
        { id: "1790000000000001", state: "rejected", code: "notSupported" },
      ],
    }
    mocks.getAdsEntityRecommendations.mockResolvedValueOnce(answer)
    const input = { network: "tiktok", level: "ad", ids: ["1790000000000001"] }
    const result = await find(
      "public",
      "/v1/ads/entities/recommendations",
    ).handler?.({ input, context: { workspace: { id: "7" } } })
    expect(mocks.getAdsEntityRecommendations).toHaveBeenLastCalledWith({
      ...input,
      workspaceId: "7",
    })
    expect(result).toBe(answer)
  })

  test("an MCP client's retry is scoped to the person it acts for, not to the client everyone shares", async () => {
    for (const subject of ["person-1", "person-2"]) {
      await find("public", "/v1/ads/entities/status").handler?.({
        input: statusInput,
        context: {
          workspace: { id: "7" },
          apiCredentialId: "mcp-oauth:client-9",
          oauthPrincipal: { subject },
          headers: new Headers({ "Idempotency-Key": "same-key" }),
        },
      })
    }
    const actors = mocks.updateAdsEntityStatus.mock.calls
      .slice(-2)
      .map(([, actor]) => actor)
    expect(actors).toEqual([
      { via: "token", credentialId: "mcp-oauth:client-9:person-1" },
      { via: "token", credentialId: "mcp-oauth:client-9:person-2" },
    ])
  })

  test("the token path sends a Google status change to the service with the token's workspace", async () => {
    const input = {
      network: "google",
      level: "adSet",
      ids: ["155"],
      status: "paused",
    }
    await find("public", "/v1/ads/entities/status").handler?.({
      input,
      context: {
        workspace: { id: "7" },
        apiCredentialId: "api-token:5",
        headers: new Headers(),
      },
    })
    expect(mocks.updateAdsEntityStatus).toHaveBeenLastCalledWith(
      { ...input, workspaceId: "7" },
      { via: "token", credentialId: "api-token:5" },
      { idempotencyKey: null },
    )
  })
})
