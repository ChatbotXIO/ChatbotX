// @vitest-environment node

import { call } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { adsPublicRouter } from "../src/features/ads/api/public"
import { adsLeadsPublicRouter } from "../src/features/ads/api/public-leads"

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
  adsLeadService,
  adsLeadExportService,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  adsLeadService: { get: vi.fn(), list: vi.fn() },
  adsLeadExportService: {
    create: vi.fn(),
    get: vi.fn(),
    download: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
}))
vi.mock("@chatbotx.io/business/ads-lead/leads", () => ({ adsLeadService }))
vi.mock("@chatbotx.io/business/ads-lead/export", () => ({
  adsLeadExportService,
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({ assertApiNotRateLimited }))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const context = {
  headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
}

const leadId = "1"
const exportId = "1"

const leadDetail = {
  id: leadId,
  state: "ready",
  source: "form",
  network: "meta",
  leadgenId: "lg-1",
  formId: null,
  formName: null,
  adId: null,
  adName: null,
  adsetId: null,
  adsetName: null,
  campaignId: null,
  campaignName: null,
  contactId: null,
  status: "new",
  value: null,
  currency: null,
  version: 1,
  isTest: false,
  recovered: false,
  erased: false,
  submittedAt: null,
  receivedAt: null,
  closedAt: null,
  failureReason: null,
  answers: [{ name: "email", values: ["a@example.com"] }],
  history: [],
}

const leadExport = {
  exportId,
  status: "queued",
  rowCount: null,
  expiresAt: null,
  createdAt: new Date(0),
  failureReason: null,
}

const download = {
  exportId,
  url: "https://example.com/f.csv",
  expiresInSeconds: 60,
}

const personalDataRoutes = {
  getLead: () => call(adsLeadsPublicRouter.getLead, { leadId }, { context }),
  exportLeads: () => call(adsLeadsPublicRouter.exportLeads, {}, { context }),
  downloadLeadExport: () =>
    call(adsLeadsPublicRouter.downloadLeadExport, { exportId }, { context }),
}

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  adsLeadService.get.mockResolvedValue(leadDetail)
  adsLeadExportService.create.mockResolvedValue(leadExport)
  adsLeadExportService.download.mockResolvedValue(download)
})

describe("real router: lead answers need the ads and contacts scopes", () => {
  for (const [name, invoke] of Object.entries(personalDataRoutes)) {
    test(`${name} refuses a token with only ads`, async () => {
      findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

      await expect(invoke()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Token is not authorized for the 'contacts' scope",
      })
      expect(adsLeadService.get).not.toHaveBeenCalled()
      expect(adsLeadExportService.create).not.toHaveBeenCalled()
      expect(adsLeadExportService.download).not.toHaveBeenCalled()
    })

    test(`${name} refuses a token with only contacts`, async () => {
      findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

      await expect(invoke()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Token is not authorized for the 'ads' scope",
      })
    })
  }

  test("an Idempotency-Key replay never skips the contacts check", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      call(
        adsLeadsPublicRouter.exportLeads,
        {},
        {
          context: {
            headers: new Headers({
              Authorization: "Bearer cbx_ws_fixture",
              "Idempotency-Key": "replay-1",
            }),
          },
        },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(adsLeadExportService.create).not.toHaveBeenCalled()
  })

  test("an empty scope list is refused", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult([]))

    await expect(personalDataRoutes.getLead()).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  test("getLead allows ads + contacts, also read-only, and unrestricted tokens", async () => {
    for (const auth of [
      authResult(["ads", "contacts"]),
      authResult(["ads", "contacts"], "read_only"),
      authResult(null),
    ]) {
      findWorkspaceByTokenHash.mockResolvedValue(auth)
      await expect(personalDataRoutes.getLead()).resolves.toMatchObject({
        id: leadId,
      })
    }
  })

  test("exportLeads and downloadLeadExport allow a full token with ads + contacts", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads", "contacts"]))

    await expect(personalDataRoutes.exportLeads()).resolves.toMatchObject({
      exportId,
    })
    await expect(
      personalDataRoutes.downloadLeadExport(),
    ).resolves.toMatchObject({ url: download.url })
  })

  test("getLeadExport (a status only) stays on the ads scope", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    adsLeadExportService.get.mockResolvedValue(leadExport)

    await expect(
      call(adsLeadsPublicRouter.getLeadExport, { exportId }, { context }),
    ).resolves.toMatchObject({ exportId })
  })

  test("listLeads (no answers) stays on the ads scope", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    adsLeadService.list.mockResolvedValue({ items: [], nextCursor: null })

    await expect(
      call(adsLeadsPublicRouter.listLeads, { limit: 50 }, { context }),
    ).resolves.toEqual({ items: [], nextCursor: null })
  })

  test("the conversion export rows (unmasked contact data) also need the contacts scope", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      call(adsPublicRouter.listConversionExportRows, {} as never, { context }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})
