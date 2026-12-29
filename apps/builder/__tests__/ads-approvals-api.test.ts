// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// Staging, deciding, listing and the approval policy (Stage 3 PR 21): who may
// call each on each path, what the handler tells the service about the caller
// (the admin flag a delete needs; the person behind an MCP client or an account
// token), and that the outer idempotency cache is off for the two calls that
// spend a token or take a lock. The oRPC builder and the gates are faked so each
// procedure's chain is read back; the services are covered in
// packages/business/__tests__/ads-approvals.test.ts.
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
    stageAdsChange: vi.fn(),
    listAdsStagedChanges: vi.fn(),
    decideAdsStagedChange: vi.fn(),
    getApprovalPolicy: vi.fn(),
    setApprovalPolicy: vi.fn(),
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
  stageAdsChange: mocks.stageAdsChange,
  listAdsStagedChanges: mocks.listAdsStagedChanges,
  decideAdsStagedChange: mocks.decideAdsStagedChange,
  getApprovalPolicy: mocks.getApprovalPolicy,
  setApprovalPolicy: mocks.setApprovalPolicy,
}))

await import("@/features/ads/api/staged-changes")
await import("@/features/ads/api/public-staged-changes")

const find = (api: Procedure["api"], suffix: string, method: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api &&
      candidate.path.endsWith(suffix) &&
      candidate.method === method,
  )
  if (!procedure) {
    throw new Error(`${api} ${method} ${suffix} not registered`)
  }
  return procedure
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset().mockResolvedValue({})
  }
})

const member = (permissions: Record<string, boolean>) => ({
  user: { id: "77" },
  workspaceMember: { permissions },
})

describe("who may call it", () => {
  test("in the builder: staging and deciding need `ads`, the list is a report read, the policy is the superAdmin's", () => {
    expect(find("private", "/ads/staged-changes", "POST").gates).toEqual([
      { kind: "authorized" },
      { kind: "permission", key: "ads" },
    ])
    expect(
      find("private", "/ads/staged-changes/{id}/decision", "POST").gates,
    ).toEqual([{ kind: "authorized" }, { kind: "permission", key: "ads" }])
    expect(find("private", "/ads/staged-changes", "GET").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    expect(find("private", "/ads/approval-policy", "GET").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    expect(find("private", "/ads/approval-policy", "PUT").gates).toEqual([
      { kind: "authorized" },
      { kind: "permission", key: "superAdmin" },
    ])
  })

  test("on the public API: the ads or adsAdmin scope (adsAdmin alone can delete directly, so it reaches the staging of a delete), and the policy only with adsAdmin", () => {
    const either = ["ads", "adsAdmin"]
    expect(find("public", "/v1/ads/staged-changes", "POST").scope).toEqual(
      either,
    )
    expect(find("public", "/v1/ads/staged-changes", "GET").scope).toEqual(
      either,
    )
    expect(
      find("public", "/v1/ads/staged-changes/{id}/decision", "POST").scope,
    ).toEqual(either)
    expect(find("public", "/v1/ads/approval-policy", "GET").scope).toEqual(
      either,
    )
    expect(find("public", "/v1/ads/approval-policy", "PUT").scope).toBe(
      "adsAdmin",
    )
  })

  test("the outer idempotency cache (keyed by credential only) is off for staging and deciding", async () => {
    const { IDEMPOTENCY_EXEMPT_PATHS } = await import(
      "@/lib/idempotency/constants"
    )

    expect(
      IDEMPOTENCY_EXEMPT_PATHS.has(
        find("public", "/v1/ads/staged-changes", "POST").path,
      ),
    ).toBe(true)
    expect(
      IDEMPOTENCY_EXEMPT_PATHS.has(
        find("public", "/v1/ads/staged-changes/{id}/decision", "POST").path,
      ),
    ).toBe(true)
  })
})

describe("what the handler tells the service about the caller", () => {
  test("a member is the builder actor; the admin flag is the superAdmin flag", async () => {
    const decide = find("private", "/ads/staged-changes/{id}/decision", "POST")
    const input = { workspaceId: "1", id: "9", decision: "approve" }

    await decide.handler?.({
      input,
      context: member({ ads: true, superAdmin: true }),
    })
    await decide.handler?.({ input, context: member({ ads: true }) })

    expect(mocks.decideAdsStagedChange.mock.calls[0]?.slice(1)).toEqual([
      { via: "builder", userId: "77" },
      { canAdmin: true, canWriteAds: true },
    ])
    expect(mocks.decideAdsStagedChange.mock.calls[1]?.[2]).toEqual({
      canAdmin: false,
      canWriteAds: true,
    })
  })

  test("a token is its credential; the admin flag is the adsAdmin scope; an MCP client or an account token is also the person behind it", async () => {
    const stage = find("public", "/v1/ads/staged-changes", "POST")
    const input = { operation: "deleteEntity", input: {} }
    const context = (extra: Record<string, unknown>) => ({
      workspace: { id: "1" },
      apiCredentialId: "api-token:5",
      apiToken: { scopes: ["ads"], permission: "full" },
      ...extra,
    })

    await stage.handler?.({ input, context: context({}) })
    await stage.handler?.({
      input,
      context: context({
        apiToken: { scopes: ["ads", "adsAdmin"], permission: "full" },
      }),
    })
    await stage.handler?.({
      input,
      context: context({ oauthPrincipal: { subject: "77" } }),
    })
    await stage.handler?.({
      input,
      context: context({ accountToken: { userId: "88" } }),
    })

    const calls = mocks.stageAdsChange.mock.calls
    expect(calls[0]?.slice(1)).toEqual([
      { via: "token", credentialId: "api-token:5", personId: undefined },
      { canAdmin: false, canWriteAds: true },
    ])
    expect(calls[1]?.[2]).toEqual({ canAdmin: true, canWriteAds: true })
    expect(calls[2]?.[1]).toEqual({
      via: "token",
      credentialId: "api-token:5:77",
      personId: "77",
    })
    expect(calls[3]?.[1]).toMatchObject({ personId: "88" })
  })

  test("a token with only adsAdmin may handle a delete but not money; a read-only token may do neither", async () => {
    const list = find("public", "/v1/ads/staged-changes", "GET")
    const context = (apiToken: Record<string, unknown>) => ({
      workspace: { id: "1" },
      apiCredentialId: "api-token:5",
      apiToken,
    })

    await list.handler?.({
      input: {},
      context: context({ scopes: ["adsAdmin"], permission: "full" }),
    })
    await list.handler?.({
      input: {},
      context: context({ scopes: null, permission: "read_only" }),
    })

    const callers = mocks.listAdsStagedChanges.mock.calls.map(
      (call) => call[1].caller,
    )
    expect(callers).toEqual([
      { canAdmin: true, canWriteAds: false },
      { canAdmin: false, canWriteAds: false },
    ])
  })
})
