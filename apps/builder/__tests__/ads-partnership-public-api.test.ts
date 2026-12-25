// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
}

type ProcedureHandler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => unknown

type CapturedProcedure = {
  route: RouteConfig
  handler?: ProcedureHandler
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: ProcedureHandler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const partnershipAdService = {
  listContent: vi.fn(),
  createDraft: vi.fn(),
}

vi.mock("@chatbotx.io/business", () => ({ partnershipAdService }))

await import("@/features/ads-campaign/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const OPERATION_RECORD = {
  id: "op-1",
  workspaceId: "1001",
  channel: "instagram",
  adAccountId: "act_1",
  name: "Ad",
  createState: "adCreated",
  publishState: "draft",
  metaCampaignId: "c1",
  metaAdSetId: "s1",
  metaAdCreativeId: "cr1",
  metaAdId: "a1",
  lastError: null,
  cleanupError: null,
  createdAt: new Date(),
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("GET /v1/ads/partnership-content", () => {
  const procedure = findProcedure("GET", "/v1/ads/partnership-content")

  test("lists the creator posts of the token's workspace", async () => {
    partnershipAdService.listContent.mockResolvedValueOnce({
      items: [{ contentId: "m_1", isAdReady: true, eligibilityErrors: [] }],
      nextCursor: "CUR",
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "1001" } },
      input: { integrationId: "7", adAccountId: "act_1", limit: 25 },
    })

    expect(partnershipAdService.listContent).toHaveBeenCalledWith({
      workspaceId: "1001",
      integrationId: "7",
      adAccountId: "act_1",
      limit: 25,
    })
    expect(result).toEqual({
      data: [{ contentId: "m_1", isAdReady: true, eligibilityErrors: [] }],
      nextCursor: "CUR",
    })
  })

  test("passes a lookup by link or code on to the same service", async () => {
    partnershipAdService.listContent.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
    })

    await procedure.handler?.({
      context: { workspace: { id: "1001" } },
      input: {
        integrationId: "7",
        adAccountId: "act_1",
        limit: 25,
        permalinks: ["https://www.instagram.com/p/a/"],
      },
    })

    expect(partnershipAdService.listContent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1001",
        permalinks: ["https://www.instagram.com/p/a/"],
      }),
    )
  })
})

describe("POST /v1/ads/partnership-ads", () => {
  const procedure = findProcedure("POST", "/v1/ads/partnership-ads")

  test("creates a partnership ad with no session user and never leaks the workspace id", async () => {
    partnershipAdService.createDraft.mockResolvedValueOnce(OPERATION_RECORD)

    const result = await procedure.handler?.({
      context: {
        workspace: { id: "1001" },
        headers: new Headers(),
        apiCredentialId: "api-token:1",
      },
      input: {
        integrationId: "7",
        adAccountId: "act_1",
        name: "Ad",
        contentId: "m_1",
        campaign: { specialAdCategories: ["NONE"] },
        adSet: {
          dailyBudgetMinorUnits: 1000,
          targeting: { countries: ["US"] },
        },
      },
    })

    expect(partnershipAdService.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1001",
        contentId: "m_1",
      }),
    )
    expect(
      partnershipAdService.createDraft.mock.calls[0]?.[0].createdBy,
    ).toBeUndefined()
    // Without the header there is no durable key.
    expect(
      partnershipAdService.createDraft.mock.calls[0]?.[0].idempotencyKey,
    ).toBeUndefined()
    expect(result).not.toHaveProperty("workspaceId")
    expect(result).toMatchObject({ id: "op-1", metaAdId: "a1" })
  })

  test("turns the Idempotency-Key header into a durable, credential-scoped key so a retry resumes the same operation", async () => {
    partnershipAdService.createDraft.mockResolvedValue(OPERATION_RECORD)
    const call = (credential: string) =>
      procedure.handler?.({
        context: {
          workspace: { id: "1001" },
          headers: new Headers({ "Idempotency-Key": "retry-1" }),
          apiCredentialId: credential,
        },
        input: {
          integrationId: "7",
          adAccountId: "act_1",
          name: "Ad",
          contentId: "m_1",
          campaign: { specialAdCategories: ["NONE"] },
          adSet: {
            dailyBudgetMinorUnits: 1000,
            targeting: { countries: ["US"] },
          },
        },
      })

    await call("api-token:1")
    await call("api-token:1")
    await call("api-token:2")

    const keys = partnershipAdService.createDraft.mock.calls.map(
      (args) => args[0].idempotencyKey,
    )
    expect(keys[0]?.startsWith("header:")).toBe(true)
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })
})
