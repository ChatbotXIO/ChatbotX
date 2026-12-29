import { describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
}

type ProcedureHandler = (args: {
  input: Record<string, unknown>
}) => Promise<unknown>

type WorkspaceMapper = (input: Record<string, unknown>) => string

type EndpointState = {
  routeConfig?: RouteConfig
  middlewares: { middleware: unknown; workspaceMapper: WorkspaceMapper }[]
  handler?: ProcedureHandler
}

// Each `adsAPI` endpoint starts its OWN chain via `authorizedAPI.route(...)`
// — a shared mutable "procedure" singleton (as a naive mock would use) would
// let a later-registered endpoint's `.handler()` silently overwrite an
// earlier one's captured state. `route()` here opens a fresh chain/state per
// call, keyed by path, so every endpoint's captured config survives the
// whole module evaluating `adsAPI`.
const {
  authorizedAPI,
  mocks,
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
} = vi.hoisted(() => {
  const endpoints = new Map<string, EndpointState>()

  function makeProcedure(state: EndpointState) {
    const procedure = {
      input: vi.fn(() => procedure),
      use: vi.fn((middleware: unknown, mapper: WorkspaceMapper) => {
        state.middlewares.push({ middleware, workspaceMapper: mapper })
        return procedure
      }),
      output: vi.fn(() => procedure),
      errors: vi.fn(() => procedure),
      handler: vi.fn((handler: ProcedureHandler) => {
        state.handler = handler
        return { handler }
      }),
    }
    return procedure
  }

  const authorizedAPIMock = {
    route: vi.fn((config: RouteConfig) => {
      const state: EndpointState = { middlewares: [], routeConfig: config }
      endpoints.set(config.path, state)
      return makeProcedure(state)
    }),
  }

  return {
    authorizedAPI: authorizedAPIMock,
    mocks: {
      listRules: vi.fn(),
      explainNotRunning: vi.fn(),
      endpoints,
    },
    workspaceAdsReadMiddleware: vi.fn(),
    workspaceAuthorizedMidddleware: vi.fn(),
  }
})

vi.mock("@/orpc", () => ({ authorizedAPI }))

vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware,
  workspaceAdsReadMiddleware,
  workspacePermissionMiddleware: (permission: string) => ({ permission }),
}))

vi.mock("@chatbotx.io/business", () => ({
  adsConversionService: {
    list: mocks.listRules,
  },
  // The view-preferences procedures' schemas, registered with the router.
  adsViewPreferenceService: {},
  adsViewPreferencesSchema: {},
  updateAdsViewPreferencesSchema: { and: () => ({}) },
}))

vi.mock("@chatbotx.io/business/ads-entity-management", () => ({}))
vi.mock("@chatbotx.io/business/ads-create", () => ({}))
vi.mock("@chatbotx.io/business/ads-tracking-link", () => ({
  adsTrackingLinkService: {},
}))
vi.mock("@chatbotx.io/business/ads-export", () => ({}))
vi.mock("@chatbotx.io/business/ads-breakdown", () => ({}))
vi.mock("@chatbotx.io/business/ads-network-history", () => ({}))
vi.mock("@chatbotx.io/business/ads-sync", () => ({ adsSyncService: {} }))
// The lead twins have their own gate test (ads-permission-matrix).
vi.mock("@/features/ads/api/leads", () => ({ adsLeadsAPI: {} }))
vi.mock("@/features/ads/api/lead-forms", () => ({ adsLeadFormsAPI: {} }))
vi.mock("@/features/ads/api/lead-signals", () => ({ adsLeadSignalsAPI: {} }))
vi.mock("@chatbotx.io/business/ads-not-running", () => ({
  adsNotRunningService: { explain: mocks.explainNotRunning },
}))
vi.mock("@chatbotx.io/business/ads-campaign-tree", () => ({
  adsCampaignTreeService: {},
}))
vi.mock("@chatbotx.io/business/ads-saved-view", () => ({
  adsSavedViewService: {},
}))
vi.mock("@chatbotx.io/business/ads-attention", () => ({
  adsAttentionService: {},
}))

vi.mock("@/features/ads/schema/public", () => ({
  capiDeliverySummaryPublicResponse: {},
  getCtwaFunnelPublicRequest: { and: () => ({}) },
}))

vi.mock("@/features/ads/schema/conversion-rule", () => {
  const passthroughSchema = {}
  return {
    listAdsConversionRulesRequest: passthroughSchema,
    listAdsConversionRulesResponse: passthroughSchema,
  }
})

import { adsAPI } from "@/features/ads/api"

const listRulesPath = "/workspaces/{workspaceId}/ads/conversion-rules"

describe("adsAPI.listRules", () => {
  test("registers listRules as an authenticated workspace-scoped endpoint", () => {
    expect(adsAPI).toHaveProperty("listRules")
    const state = mocks.endpoints.get(listRulesPath)
    expect(state?.routeConfig).toEqual({
      method: "GET",
      path: listRulesPath,
      summary: "List Ads conversion rules",
      tags: ["Ads"],
    })
    expect(state?.middlewares.map(({ middleware }) => middleware)).toEqual([
      workspaceAuthorizedMidddleware,
      { permission: "ads" },
    ])
    for (const { workspaceMapper } of state?.middlewares ?? []) {
      expect(workspaceMapper({ workspaceId: "ws-1" })).toBe("ws-1")
    }
  })

  test("lists the workspace's rules once the permission gate has passed", async () => {
    mocks.listRules.mockResolvedValueOnce([{ id: "rule-1" }])
    const input = { workspaceId: "ws-1", channel: "whatsapp" }

    const state = mocks.endpoints.get(listRulesPath)

    await expect(state?.handler?.({ input })).resolves.toEqual({
      data: [{ id: "rule-1" }],
    })
    expect(mocks.listRules).toHaveBeenCalledWith(input)
  })
})

describe("adsAPI.explainNotRunning", () => {
  const explainPath = "/workspaces/{workspaceId}/ads/campaign-tree/explain"

  test("needs a member who may read ads, scoped to the workspace of the input", () => {
    const state = mocks.endpoints.get(explainPath)
    expect(state?.middlewares.map(({ middleware }) => middleware)).toEqual([
      workspaceAuthorizedMidddleware,
      workspaceAdsReadMiddleware,
    ])
    for (const { workspaceMapper } of state?.middlewares ?? []) {
      expect(workspaceMapper({ workspaceId: "ws-1" })).toBe("ws-1")
    }
  })

  test("explains through the same service as the public procedure, with the workspace of the input", async () => {
    mocks.explainNotRunning.mockResolvedValueOnce({ verdict: "noReasonFound" })
    const input = { workspaceId: "ws-1", level: "ad", id: "30" }

    const state = mocks.endpoints.get(explainPath)

    await expect(state?.handler?.({ input })).resolves.toEqual({
      verdict: "noReasonFound",
    })
    expect(mocks.explainNotRunning).toHaveBeenCalledWith(input)
  })
})
