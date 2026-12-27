// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.getCreateRequest / ads.resumeCreate / ads.removeCreatedParts and their
// builder twins (Stage 5 PR 1a): who may call them and that both paths call the
// same service with the caller's workspace. The oRPC builder and the gates are
// faked so each procedure's chain is read back; the services are covered in
// packages/business/__tests__/integration/ads-create-ledger-db.test.ts.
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
    getAdsCreateRequest: vi.fn(),
    resumeAdsCreate: vi.fn(),
    removeAdsCreatedParts: vi.fn(),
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
vi.mock("@chatbotx.io/business/ads-create", () => ({
  getAdsCreateRequest: mocks.getAdsCreateRequest,
  resumeAdsCreate: mocks.resumeAdsCreate,
  removeAdsCreatedParts: mocks.removeAdsCreatedParts,
}))

import { removeCreatedPartsInputSchema } from "@chatbotx.io/business/ads-create/schema"

await import("@/features/ads/api/create-requests")
await import("@/features/ads/api/public-create-requests")

const find = (api: Procedure["api"], suffix: string, method?: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api &&
      candidate.path.endsWith(suffix) &&
      (method === undefined || candidate.method === method),
  )
  if (!procedure) {
    throw new Error(`${api} ${suffix} not registered`)
  }
  return procedure
}

beforeEach(() => {
  mocks.getAdsCreateRequest.mockReset().mockResolvedValue({ requestId: "9" })
  mocks.resumeAdsCreate.mockReset().mockResolvedValue({ requestId: "9" })
  mocks.removeAdsCreatedParts.mockReset().mockResolvedValue({ requestId: "9" })
})

describe("permissions", () => {
  test("reading a request is a report read; resuming and removing need the member permission ads", () => {
    expect(find("private", "/ads/create-requests/{requestId}").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    for (const suffix of ["/resume", "/remove-parts"]) {
      expect(find("private", suffix).gates).toEqual([
        { kind: "authorized" },
        { kind: "permission", key: "ads" },
      ])
    }
  })

  test("the public operations need the ads scope; resume and remove are POSTs, so a read-only token is refused", () => {
    expect(
      find("public", "/v1/ads/create-requests/{requestId}", "GET"),
    ).toMatchObject({ method: "GET", scope: "ads" })
    for (const suffix of ["/resume", "/remove-parts"]) {
      expect(find("public", suffix)).toMatchObject({
        method: "POST",
        scope: "ads",
      })
    }
  })
})

describe("both paths call the same service with the caller's workspace", () => {
  test("the public handlers take the workspace from the token", async () => {
    const context = { workspace: { id: "ws-1" } }
    await find(
      "public",
      "/v1/ads/create-requests/{requestId}",
      "GET",
    ).handler?.({ input: { requestId: "9" }, context })
    await find("public", "/resume").handler?.({
      input: { requestId: "9" },
      context,
    })
    await find("public", "/remove-parts").handler?.({
      input: { requestId: "9", confirm: true },
      context,
    })

    expect(mocks.getAdsCreateRequest).toHaveBeenCalledWith({
      requestId: "9",
      workspaceId: "ws-1",
    })
    expect(mocks.resumeAdsCreate).toHaveBeenCalledWith({
      requestId: "9",
      workspaceId: "ws-1",
    })
    expect(mocks.removeAdsCreatedParts).toHaveBeenCalledWith({
      requestId: "9",
      confirm: true,
      workspaceId: "ws-1",
    })
  })

  test("the builder handlers pass the workspace of the path", async () => {
    await find("private", "/resume").handler?.({
      input: { requestId: "9", workspaceId: "ws-2" },
      context: {},
    })

    expect(mocks.resumeAdsCreate).toHaveBeenCalledWith({
      requestId: "9",
      workspaceId: "ws-2",
    })
  })
})

describe("removing needs an explicit confirmation", () => {
  test("`confirm: true` is required", () => {
    expect(
      removeCreatedPartsInputSchema.safeParse({ requestId: "9" }).success,
    ).toBe(false)
    expect(
      removeCreatedPartsInputSchema.safeParse({
        requestId: "9",
        confirm: false,
      }).success,
    ).toBe(false)
    expect(
      removeCreatedPartsInputSchema.safeParse({ requestId: "9", confirm: true })
        .success,
    ).toBe(true)
  })
})
