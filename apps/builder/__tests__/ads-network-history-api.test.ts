// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.listNetworkChanges and its builder twin: who may call them, that both
// paths call the same service with the caller's own workspace, and who may see
// the names of people. The oRPC builder and the gates are faked so each
// procedure's chain is read back; the service is covered in
// packages/business/__tests__/ads-network-history.test.ts.
type Gate = { kind: "authorized" } | { kind: "adsRead" }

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
  mocks: { listAdsNetworkChanges: vi.fn() },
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
vi.mock("@chatbotx.io/business/ads-network-history", () => ({
  listAdsNetworkChanges: mocks.listAdsNetworkChanges,
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnListingResource: {},
}))

await import("@/features/ads/api/network-history")
await import("@/features/ads/api/public-network-history")

const find = (api: Procedure["api"], path: string): Procedure => {
  const procedure = procedures.find(
    (candidate) => candidate.api === api && candidate.path.endsWith(path),
  )
  if (!procedure) {
    throw new Error(`no ${api} procedure ${path}`)
  }
  return procedure
}

const PRIVATE = "/ads/network-changes"
const PUBLIC = "/v1/ads/network-changes"

beforeEach(() => mocks.listAdsNetworkChanges.mockReset().mockResolvedValue({}))

describe("ads.listNetworkChanges", () => {
  test("a report read in the builder; the ads scope on the public API, a GET so a read-only token works", () => {
    expect(find("private", PRIVATE).gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    expect(find("public", PUBLIC)).toMatchObject({
      method: "GET",
      scope: "ads",
    })
  })

  test("both paths read the caller's own workspace only", async () => {
    await find("private", PRIVATE).handler?.({
      input: { workspaceId: "7", network: "meta" },
      context: { workspaceMember: { permissions: {} } },
    })
    expect(mocks.listAdsNetworkChanges).toHaveBeenLastCalledWith(
      { workspaceId: "7", network: "meta" },
      { canSeePeople: false },
    )
    await find("public", PUBLIC).handler?.({
      input: { workspaceId: "999", network: "meta" },
      context: { workspace: { id: "7" }, apiToken: { scopes: ["ads"] } },
    })
    expect(mocks.listAdsNetworkChanges).toHaveBeenLastCalledWith(
      { workspaceId: "7", network: "meta" },
      { canSeePeople: false },
    )
  })
})

describe("who sees the names of people", () => {
  const seen = () =>
    mocks.listAdsNetworkChanges.mock.lastCall?.[1].canSeePeople as boolean

  test.each([
    ["a token with the ads scope only", ["ads"], false],
    ["a token with ads and adsAdmin", ["ads", "adsAdmin"], true],
    ["a token with every scope", null, true],
  ])("%s", async (_label, scopes, expected) => {
    await find("public", PUBLIC).handler?.({
      input: { network: "google" },
      context: { workspace: { id: "7" }, apiToken: { scopes } },
    })
    expect(seen()).toBe(expected)
  })

  test.each([
    ["a member who is a workspace admin", { superAdmin: true }, true],
    ["a member who is not", { ads: true }, false],
  ])("%s (builder)", async (_label, permissions, expected) => {
    await find("private", PRIVATE).handler?.({
      input: { workspaceId: "7", network: "google" },
      context: { workspaceMember: { permissions } },
    })
    expect(seen()).toBe(expected)
  })
})
