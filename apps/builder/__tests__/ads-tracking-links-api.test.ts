// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.*TrackingLink* / ads.*CostEntr* and their builder twins (stage 1 PR 8):
// who may call them and that both paths call the same service with the
// caller's workspace. The oRPC builder and the gates are faked so each
// procedure's chain is read back; the service is covered in
// packages/business/__tests__/ads-tracking-link-service.test.ts.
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
    create: vi.fn(),
    list: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    createCostEntry: vi.fn(),
    listCostEntries: vi.fn(),
    deleteCostEntry: vi.fn(),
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
vi.mock("@chatbotx.io/business/ads-tracking-link", () => ({
  adsTrackingLinkService: mocks,
}))
vi.mock("@chatbotx.io/business/ads-tracking-link/schema", () => {
  const schema = { meta: () => schema, extend: () => schema }
  return new Proxy({}, { get: () => schema, has: () => true })
})

await import("@/features/ads/api/tracking-links")
await import("@/features/ads/api/public-tracking-links")

const find = (api: Procedure["api"], method: string, suffix: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api &&
      candidate.method === method &&
      candidate.path.endsWith(suffix),
  )
  if (!procedure) {
    throw new Error(`${api} ${method} ${suffix} not registered`)
  }
  return procedure
}

const WRITES = [
  ["POST", "/ads/tracking-links"],
  ["PATCH", "/ads/tracking-links/{id}"],
  ["DELETE", "/ads/tracking-links/{id}"],
  ["POST", "/ads/tracking-links/{trackingLinkId}/cost-entries"],
  ["DELETE", "/ads/cost-entries/{id}"],
] as const
const READS = [
  ["GET", "/ads/tracking-links"],
  ["GET", "/ads/tracking-links/{trackingLinkId}/cost-entries"],
] as const

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset().mockResolvedValue({})
  }
})

describe("permissions", () => {
  test("builder writes need the member permission ads; reads are a report read (ads or analytics)", () => {
    for (const [method, path] of WRITES) {
      expect(find("private", method, path).gates).toEqual([
        { kind: "authorized" },
        { kind: "permission", key: "ads" },
      ])
    }
    for (const [method, path] of READS) {
      expect(find("private", method, path).gates).toEqual([
        { kind: "authorized" },
        { kind: "adsRead" },
      ])
    }
  })

  test("every public operation needs the ads scope; writes are not GETs, so a read-only token is refused", () => {
    for (const [method, path] of [...WRITES, ...READS]) {
      expect(find("public", method, `/v1${path}`)).toMatchObject({
        method,
        scope: "ads",
      })
    }
  })
})

describe("one service for both paths", () => {
  test("the token's workspace always wins and an API write has no member; the builder passes the member", async () => {
    const input = { name: "Banner", network: "zalo", inboxId: "9" }
    await find("public", "POST", "/v1/ads/tracking-links").handler?.({
      input: { ...input, workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.create).toHaveBeenLastCalledWith(
      { ...input, workspaceId: "7" },
      { userId: null },
    )

    await find("private", "POST", "/ads/tracking-links").handler?.({
      input: { ...input, workspaceId: "7" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.create).toHaveBeenLastCalledWith(
      { ...input, workspaceId: "7" },
      { userId: "u1" },
    )

    await find("public", "DELETE", "/v1/ads/cost-entries/{id}").handler?.({
      input: { id: "5", workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.deleteCostEntry).toHaveBeenLastCalledWith({
      id: "5",
      workspaceId: "7",
    })

    const cost = {
      trackingLinkId: "77",
      fromDate: "2026-12-10",
      toDate: "2026-12-16",
      amount: "700000",
      currency: "VND",
    }
    await find(
      "public",
      "POST",
      "/v1/ads/tracking-links/{trackingLinkId}/cost-entries",
    ).handler?.({
      input: { ...cost, workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.createCostEntry).toHaveBeenLastCalledWith(
      { ...cost, workspaceId: "7" },
      { userId: null },
    )
  })
})
