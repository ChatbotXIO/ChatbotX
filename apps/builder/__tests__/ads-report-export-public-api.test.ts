// @vitest-environment node

import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import { OpenAPIGenerator } from "@orpc/openapi"
import type { AnyProcedure } from "@orpc/server"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  exportAdsReport: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState: mocks.getAccessState },
  quotaEnforcementService: { isAtLimit: mocks.isAtLimit },
}))
vi.mock("@chatbotx.io/business/ads-export", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  exportAdsReport: mocks.exportAdsReport,
}))
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: mocks.assertApiNotRateLimited,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { call } = await import("@orpc/server")
const { ConversionsRequestError } = await import("@chatbotx.io/business")
const { adsPublicRouter } = await import("../src/features/ads/api/public")
const { adsExportPublicRouter } = await import(
  "../src/features/ads/api/public-export"
)

const authResult = (
  scopes: string[] | null,
  permission: WorkspaceApiTokenPermission = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})
const invoke = (input: Record<string, unknown>) =>
  // Raw query input, as the HTTP handler passes it: the schema parses it.
  call(adsPublicRouter.exportReport as AnyProcedure, input, {
    context: {
      headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
    },
  })

const INPUT = {
  tab: "attributed",
  from: "2026-12-01T00:00:00+07:00",
  to: "2026-12-08T00:00:00+07:00",
  level: "campaign",
  columns: "closed,rev,spend",
}
const FILE = {
  state: "ready",
  fileName: "ads-attributed-campaign-2026-12-01-2026-12-07.csv",
  mimeType: "text/csv;charset=utf-8",
  csv: '\uFEFF"rowType"\n',
  rowCount: 0,
  dataAsOf: "2026-12-08T03:00:00.000Z",
}

beforeEach(() => {
  mocks.findWorkspaceByTokenHash.mockReset()
  mocks.exportAdsReport.mockReset()
})

describe("ads.exportReport", () => {
  test("a read-only reporting token downloads the file of its own workspace", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )
    mocks.exportAdsReport.mockResolvedValue(FILE)

    await expect(invoke(INPUT)).resolves.toEqual(FILE)
    expect(mocks.exportAdsReport).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        tab: "attributed",
        level: "campaign",
        columns: ["closed", "rev", "spend"],
      }),
    )
  })

  test("a failed ownership write propagates unmapped (the transport answers 500) with no file, not a cut or lower-numbers CSV", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.exportAdsReport.mockRejectedValue(new Error("db down"))

    await expect(invoke(INPUT)).rejects.toThrow("db down")
  })

  test("a token without the ads scope is refused before anything is read", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(invoke(INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(mocks.exportAdsReport).not.toHaveBeenCalled()
  })

  test("an inbox of another workspace is a 400, with no file", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.exportAdsReport.mockRejectedValue(
      new ConversionsRequestError("invalidInboxIds"),
    )

    await expect(invoke({ ...INPUT, inboxIds: "123" })).rejects.toMatchObject({
      status: 400,
    })
  })

  test("a report over a limit answers tooLarge, never a cut file", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    mocks.exportAdsReport.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })

    await expect(invoke(INPUT)).resolves.toEqual({
      state: "tooLarge",
      reason: "tooManyRows",
    })
  })

  test("unknown columns and a time export without its bucket are refused as invalid input", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke({ ...INPUT, columns: "closed,nope" }),
    ).rejects.toMatchObject({ code: "invalidRequestData", status: 422 })
    await expect(
      invoke({ ...INPUT, tab: "time", level: undefined, columns: "phones" }),
    ).rejects.toMatchObject({ code: "invalidRequestData", status: 422 })
    expect(mocks.exportAdsReport).not.toHaveBeenCalled()
  })

  test("is a GET with an example, so read-only tokens and the CLI can use it", async () => {
    const spec = await new OpenAPIGenerator({
      schemaConverters: [new ZodToJsonSchemaConverter()],
    }).generate(
      { ads: adsExportPublicRouter },
      { info: { title: "t", version: "1" } },
    )
    const operation = spec.paths?.["/v1/ads/reports/export"]?.get
    expect(operation?.operationId).toBe("ads.exportReport")
    expect(
      operation?.parameters?.map((parameter) =>
        "name" in parameter ? parameter.name : null,
      ),
    ).toEqual(
      expect.arrayContaining([
        "tab",
        "columns",
        "from",
        "to",
        "bucket",
        "level",
      ]),
    )
  })
})
