// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.deleteEntity / ads.previewDeleteEntity / ads.duplicateEntity and the
// advice hide (Stage 3 PR 18, 16, 5): who may call them on each path, that the
// delete stays possible on a workspace whose plan has expired, and that both
// paths call the same service with the caller's workspace. The oRPC builder and
// the gates are faked so each procedure's chain is read back; the services are
// covered in packages/business/__tests__/ads-entity-structure.test.ts.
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
    deleteAdsEntity: vi.fn(),
    previewDeleteAdsEntity: vi.fn(),
    duplicateAdsEntity: vi.fn(),
    dismissAdsAdvice: vi.fn(),
    restoreAdsAdvice: vi.fn(),
    listDismissedAdvice: vi.fn(),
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
  deleteAdsEntity: mocks.deleteAdsEntity,
  previewDeleteAdsEntity: mocks.previewDeleteAdsEntity,
  duplicateAdsEntity: mocks.duplicateAdsEntity,
  dismissAdsAdvice: mocks.dismissAdsAdvice,
  restoreAdsAdvice: mocks.restoreAdsAdvice,
  listDismissedAdvice: mocks.listDismissedAdvice,
  getAdsEntityRecommendations: vi.fn(),
  getSpendGuardRails: vi.fn(),
  listAdsChanges: vi.fn(),
  previewAdsBulkChange: vi.fn(),
  previewAdsEntityChange: vi.fn(),
  setSpendGuardRails: vi.fn(),
  updateAdsBulkEntities: vi.fn(),
  updateAdsEntity: vi.fn(),
  updateAdsEntityStatus: vi.fn(),
}))

const { assertWorkspaceOwnerAccessForMethod } = await import(
  "@/lib/workspace/authorize-workspace-access"
)
await import("@/features/ads/api/entity-management")
await import("@/features/ads/api/public-entity-management")

const find = (api: Procedure["api"], suffix: string, method?: string) => {
  const procedure = procedures.find(
    (candidate) =>
      candidate.api === api &&
      candidate.path.endsWith(suffix) &&
      (method === undefined || candidate.method === method),
  )
  if (!procedure) {
    throw new Error(`${api} ${method ?? ""} ${suffix} not registered`)
  }
  return procedure
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset().mockResolvedValue({})
  }
})

const target = { network: "meta", level: "adSet", id: "200" }

describe("delete: who may call it", () => {
  test("in the builder only a workspace superAdmin (not the ads permission), on both the preview and the delete", () => {
    for (const procedure of [
      find("private", "/ads/entities", "DELETE"),
      find("private", "/ads/entities/delete-preview"),
    ]) {
      expect(procedure.gates).toEqual([
        { kind: "authorized" },
        { kind: "permission", key: "superAdmin" },
      ])
    }
  })

  test("on the public API only a token with the adsAdmin scope, on both the preview and the delete", () => {
    expect(find("public", "/v1/ads/entities/{id}", "DELETE")).toMatchObject({
      scope: "adsAdmin",
    })
    expect(find("public", "/v1/ads/entities/delete-preview")).toMatchObject({
      method: "GET",
      scope: "adsAdmin",
    })
  })

  test("the outer idempotency cache (keyed by credential only) is off for the delete and the duplicate: their own ledger is scoped to workspace and caller", async () => {
    const { IDEMPOTENCY_EXEMPT_PATHS } = await import(
      "@/lib/idempotency/constants"
    )

    expect(
      IDEMPOTENCY_EXEMPT_PATHS.has(
        find("public", "/v1/ads/entities/{id}", "DELETE").path,
      ),
    ).toBe(true)
    expect(
      IDEMPOTENCY_EXEMPT_PATHS.has(
        find("public", "/v1/ads/entities/duplicate").path,
      ),
    ).toBe(true)
  })

  test("the delete is a DELETE (and the preview a GET), so a workspace whose plan has expired may still delete", async () => {
    expect(find("private", "/ads/entities", "DELETE").method).toBe("DELETE")
    for (const method of ["DELETE", "GET"] as const) {
      await expect(
        assertWorkspaceOwnerAccessForMethod({ method, ownerId: "owner-1" }),
      ).resolves.toBeUndefined()
    }
  })
})

describe("duplicate and advice: who may call them", () => {
  test("a member with the ads permission; a token with the ads scope", () => {
    for (const suffix of [
      "/ads/entities/duplicate",
      "/ads/advice/dismiss",
      "/ads/advice/restore",
    ]) {
      expect(find("private", suffix).gates).toEqual([
        { kind: "authorized" },
        { kind: "permission", key: "ads" },
      ])
    }
    for (const suffix of [
      "/v1/ads/entities/duplicate",
      "/v1/ads/advice/dismiss",
      "/v1/ads/advice/restore",
    ]) {
      expect(find("public", suffix)).toMatchObject({
        method: "POST",
        scope: "ads",
      })
    }
  })

  test("the list of hidden advice is a report read, and a GET so a read-only token works", () => {
    expect(find("private", "/ads/advice/dismissed").gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
    expect(find("public", "/v1/ads/advice/dismissed")).toMatchObject({
      method: "GET",
      scope: "ads",
    })
  })
})

describe("one service for both paths", () => {
  test("delete: the builder names the member, the token path takes the workspace from the token and passes the key", async () => {
    await find("private", "/ads/entities", "DELETE").handler?.({
      input: { ...target, workspaceId: "7", previewToken: "t" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.deleteAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7", previewToken: "t" },
      { via: "builder", userId: "u1" },
      { idempotencyKey: undefined },
    )
    // The dialog's own key reaches the durable claim, and is not part of the input.
    await find("private", "/ads/entities", "DELETE").handler?.({
      input: { ...target, workspaceId: "7", idempotencyKey: "dialog-1" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.deleteAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7" },
      { via: "builder", userId: "u1" },
      { idempotencyKey: "dialog-1" },
    )

    await find("public", "/v1/ads/entities/{id}", "DELETE").handler?.({
      input: { ...target, workspaceId: "999", previewToken: "t" },
      context: {
        workspace: { id: "7" },
        apiCredentialId: "api-token:5",
        headers: new Headers({ "Idempotency-Key": " retry-1 " }),
      },
    })
    expect(mocks.deleteAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7", previewToken: "t" },
      { via: "token", credentialId: "api-token:5" },
      { idempotencyKey: "retry-1" },
    )
  })

  test("preview of a delete and duplicate go to their own service with the caller", async () => {
    await find("private", "/ads/entities/delete-preview").handler?.({
      input: { ...target, workspaceId: "7" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.previewDeleteAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7" },
      { via: "builder", userId: "u1" },
    )
    await find("public", "/v1/ads/entities/duplicate").handler?.({
      input: { ...target, workspaceId: "999", deepCopy: true },
      context: {
        workspace: { id: "7" },
        apiCredentialId: "api-token:5",
        headers: new Headers(),
      },
    })
    expect(mocks.duplicateAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7", deepCopy: true },
      { via: "token", credentialId: "api-token:5" },
      { idempotencyKey: null },
    )
  })

  test("duplicate in the builder takes the dialog's key too", async () => {
    await find("private", "/ads/entities/duplicate").handler?.({
      input: { ...target, workspaceId: "7", idempotencyKey: "dialog-2" },
      context: { user: { id: "u1" } },
    })

    expect(mocks.duplicateAdsEntity).toHaveBeenLastCalledWith(
      { ...target, workspaceId: "7" },
      { via: "builder", userId: "u1" },
      { idempotencyKey: "dialog-2" },
    )
  })

  test("hiding advice records who hid it in the builder and nobody on a token; both stay in the caller's workspace", async () => {
    const advice = { ...target, adviceKey: "CAMPAIGN_BUDGET" }
    await find("private", "/ads/advice/dismiss").handler?.({
      input: { ...advice, workspaceId: "7" },
      context: { user: { id: "u1" } },
    })
    expect(mocks.dismissAdsAdvice).toHaveBeenLastCalledWith(
      { ...advice, workspaceId: "7" },
      { userId: "u1" },
    )
    await find("public", "/v1/ads/advice/dismiss").handler?.({
      input: { ...advice, workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.dismissAdsAdvice).toHaveBeenLastCalledWith(
      { ...advice, workspaceId: "7" },
      { userId: null },
    )
    await find("public", "/v1/ads/advice/restore").handler?.({
      input: { ...advice, workspaceId: "999" },
      context: { workspace: { id: "7" } },
    })
    expect(mocks.restoreAdsAdvice).toHaveBeenLastCalledWith({
      ...advice,
      workspaceId: "7",
    })
    await find("public", "/v1/ads/advice/dismissed").handler?.({
      input: {},
      context: { workspace: { id: "7" } },
    })
    expect(mocks.listDismissedAdvice).toHaveBeenLastCalledWith("7")
  })
})
