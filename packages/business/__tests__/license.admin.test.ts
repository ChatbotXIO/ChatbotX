import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(async () => undefined),
  invalidate: vi.fn(),
  verify: vi.fn(),
  current: {
    state: "valid",
    licenseId: "l1",
    issuedAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-02-01T00:00:00Z",
  },
  edition: "enterprise" as string,
  licenseKey: "env-token" as string | undefined,
  usage: null as unknown,
  logError: vi.fn(),
  lastRefresh: vi.fn(async () => null as unknown),
}))

vi.mock("@chatbotx.io/database/repositories/license", () => ({
  licenseRepository: { upsert: mocks.upsert },
}))
vi.mock("../src/keys", () => ({
  isEnterprise: () => mocks.edition === "enterprise",
  keys: () => ({
    LICENSE_KEY: mocks.licenseKey,
    LICENSE_REFRESH_ENABLED: true,
    LICENSE_REFRESH_URL: "https://licenses.test/api/licenses/refresh",
  }),
}))
vi.mock("../src/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: mocks.logError },
}))
vi.mock("../src/enterprise/license/deployment-pool", () => ({
  getInstallationId: async () => "inst",
}))
vi.mock("../src/enterprise/license/deployment-usage", () => ({
  getDeploymentLimitRows: async () => [],
  getDeploymentUsage: async () => mocks.usage,
  getLastLicenseRefresh: mocks.lastRefresh,
}))
vi.mock("../src/enterprise/license/refresh", () => ({
  refreshLicense: async () => ({ status: "unchanged", expiresAt: "x" }),
}))
vi.mock("../src/enterprise/license/public-keys", () => ({
  LICENSE_PUBLIC_KEYS: {},
}))
vi.mock("../src/enterprise/license/service", () => ({
  getLicenseStatus: async () => mocks.current,
  invalidateLicenseCache: mocks.invalidate,
  isNewerLicense: (a: { issuedAt: string }, b: { issuedAt: string }) =>
    Date.parse(a.issuedAt) > Date.parse(b.issuedAt),
  resolveAllowedTiers: () => ["enterprise"],
  verifyLicenseToken: mocks.verify,
}))

const { licenseAdminService } = await import("../src/enterprise/license/admin")

const valid = (over: Record<string, unknown> = {}) => ({
  state: "valid",
  licenseId: "l1",
  issuedAt: "2026-01-15T00:00:00Z",
  expiresAt: "2026-03-01T00:00:00Z",
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.edition = "enterprise"
  mocks.licenseKey = "env-token"
  // First call = the env anchor, second = the pasted candidate.
  mocks.verify.mockReset()
})

describe("licenseAdminService.pasteToken", () => {
  test("stores a newer token of the same license and drops the cache", async () => {
    mocks.verify
      .mockResolvedValueOnce(valid({ issuedAt: "2025-01-01T00:00:00Z" }))
      .mockResolvedValueOnce(valid())

    const result = await licenseAdminService.pasteToken(" new-token ")

    expect(result).toEqual({
      status: "stored",
      expiresAt: "2026-03-01T00:00:00Z",
    })
    expect(mocks.upsert).toHaveBeenCalledWith({
      licenseId: "l1",
      token: "new-token",
      expiresAt: new Date("2026-03-01T00:00:00Z"),
    })
    expect(mocks.invalidate).toHaveBeenCalled()
  })

  test("rejects a token of a different licenseId", async () => {
    mocks.verify
      .mockResolvedValueOnce(valid())
      .mockResolvedValueOnce(valid({ licenseId: "other" }))

    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "different_license",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("rejects an invalid or expired token", async () => {
    mocks.verify
      .mockResolvedValueOnce(valid())
      .mockResolvedValueOnce(valid({ state: "expired" }))

    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "invalid",
    })
  })

  test("rejects a token that is not newer than the live one", async () => {
    mocks.verify
      .mockResolvedValueOnce(valid())
      .mockResolvedValueOnce(valid({ issuedAt: "2025-12-01T00:00:00Z" }))

    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "not_newer",
    })
  })

  test("refuses outside the enterprise edition and without LICENSE_KEY", async () => {
    mocks.edition = "community"
    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "not_enterprise",
    })
    mocks.edition = "enterprise"
    mocks.licenseKey = undefined
    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "no_license_key",
    })
  })
})

describe("licenseAdminService.exportUsage", () => {
  test("the offline usage file carries the reported periods", async () => {
    mocks.current = valid()
    mocks.usage = {
      periodStart: "2026-12-01T00:00:00.000Z",
      metrics: { workspaces: 1 },
      periods: [
        {
          periodStart: "2026-11-01T00:00:00.000Z",
          periodEnd: "2026-12-01T00:00:00.000Z",
          observedAt: "2026-11-30T23:00:00.000Z",
          workspacesPeak: 2,
          channelsPeak: 0,
          teamMembersPeak: 0,
          macUsed: 9,
          monthlyBotMessagesUsed: 0,
          botMessagesUsed: 0,
        },
      ],
    }

    const file = await licenseAdminService.exportUsage()

    expect(file).toMatchObject({
      licenseId: "l1",
      installationId: "inst",
      usage: {
        periods: [
          expect.objectContaining({
            periodStart: "2026-11-01T00:00:00.000Z",
            macUsed: 9,
          }),
        ],
      },
    })
  })
})

describe("licenseAdminService vendor calls", () => {
  test("a non-OK response is logged and carries the vendor error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "license_inactive" }, { status: 403 }),
      ),
    )

    await expect(licenseAdminService.listPacks()).resolves.toEqual({
      status: "failed",
      reason: "vendor_error",
      detail: "license_inactive",
    })
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403 }),
      "license: vendor returned a non-OK status",
    )
    vi.unstubAllGlobals()
  })

  test("an OK response whose body does not parse is bad_body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 200 })),
    )

    await expect(licenseAdminService.listPacks()).resolves.toEqual({
      status: "failed",
      reason: "bad_body",
    })
    expect(mocks.logError).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe("licenseAdminService.getOverview", () => {
  test("logs a failed last-refresh read and still answers", async () => {
    mocks.lastRefresh.mockRejectedValueOnce(new Error("db down"))

    const overview = await licenseAdminService.getOverview()

    expect(overview.lastRefresh).toBeNull()
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "license: could not read the last refresh",
    )
  })
})
