import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { licensePacksResponseSchema } from "../src/enterprise/license/schema"

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(async () => undefined),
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
  logWarn: vi.fn(),
  lastRefresh: vi.fn(async () => null as unknown),
  /** Whether the locked fresh re-check finds a newer token already stored. */
  storedNewer: false,
  anchorLicenseId: undefined as string | undefined,
  noStoredToken: false,
  claimAnchor: vi.fn(),
  invalidateLicenseCache: vi.fn(),
  refreshEnabled: true,
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  },
}))

vi.mock("../src/enterprise/license/anchor", () => ({
  claimAnchor: mocks.claimAnchor,
  readAnchorLicenseId: async () => mocks.anchorLicenseId,
}))

vi.mock("@chatbotx.io/database/repositories/license", () => ({
  licenseRepository: { upsert: mocks.upsert },
}))
vi.mock("../src/keys", async (importOriginal) => ({
  LICENSE_REFRESH_URL_SUFFIX: (
    await importOriginal<typeof import("../src/keys")>()
  ).LICENSE_REFRESH_URL_SUFFIX,
  isEnterprise: () => mocks.edition === "enterprise",
  keys: () => ({
    LICENSE_KEY: mocks.licenseKey,
    LICENSE_REFRESH_ENABLED: mocks.refreshEnabled,
    LICENSE_REFRESH_URL: "https://licenses.test/api/licenses/refresh",
  }),
}))
vi.mock("../src/logger", () => ({
  logger: { info: vi.fn(), warn: mocks.logWarn, error: mocks.logError },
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
  isNewerLicense: (a: { issuedAt: string }, b: { issuedAt: string }) =>
    Date.parse(a.issuedAt) > Date.parse(b.issuedAt),
  resolveAllowedTiers: () => ["enterprise"],
  // `LICENSE_KEY` wins; without it the anchor's stored token.
  resolveAnchorToken: async () =>
    mocks.licenseKey ??
    (mocks.anchorLicenseId && !mocks.noStoredToken
      ? "anchor-token"
      : undefined),
  invalidateLicenseCache: mocks.invalidateLicenseCache,
  storeLicenseTokenIfNewer: async (input: {
    candidate: { licenseId: string; expiresAt: string }
    token: string
  }) => {
    if (mocks.storedNewer) {
      return { status: "not_newer", current: mocks.current }
    }
    await mocks.upsert({
      licenseId: input.candidate.licenseId,
      token: input.token,
      expiresAt: new Date(input.candidate.expiresAt),
    })
    return { status: "stored" }
  },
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
  mocks.storedNewer = false
  mocks.anchorLicenseId = undefined
  mocks.noStoredToken = false
  mocks.refreshEnabled = true
  mocks.claimAnchor.mockResolvedValue({ status: "claimed" })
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
  })

  test("rejects a token once a newer one was stored since the cached read (O1)", async () => {
    mocks.storedNewer = true
    mocks.verify
      .mockResolvedValueOnce(valid({ issuedAt: "2025-01-01T00:00:00Z" }))
      .mockResolvedValueOnce(valid())

    await expect(licenseAdminService.pasteToken("t")).resolves.toEqual({
      status: "rejected",
      reason: "not_newer",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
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
    expect(mocks.logWarn).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403 }),
      "license: vendor returned a non-OK status",
    )
    vi.unstubAllGlobals()
  })

  test("a 5xx answer is logged as an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 502 })),
    )

    await expect(licenseAdminService.listPacks()).resolves.toMatchObject({
      detail: "http_502",
    })
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 502 }),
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

  test("a JSON body of the wrong shape is bad_body (I2)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ packs: [{ id: 1 }] })),
    )

    await expect(licenseAdminService.listPacks()).resolves.toEqual({
      status: "failed",
      reason: "bad_body",
    })
    vi.unstubAllGlobals()
  })

  test("a checkout answer without a URL is bad_body (I2)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ url: 42 })),
    )

    await expect(
      licenseAdminService.startTopUp({
        packId: "1",
        returnUrl: "https://example.test/admin/license",
      }),
    ).resolves.toEqual({ status: "failed", reason: "bad_body" })
    vi.unstubAllGlobals()
  })

  test("calls the action beside the refresh endpoint (S4)", async () => {
    const fetchMock = vi.fn(async () => Response.json({ packs: [] }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(licenseAdminService.listPacks()).resolves.toEqual({
      status: "ok",
      data: { packs: [] },
    })
    expect(fetchMock).toHaveBeenCalledWith(
      "https://licenses.test/api/licenses/top-up-session",
      expect.anything(),
    )
    vi.unstubAllGlobals()
  })
})

describe("licensePacksResponseSchema paymentMethod", () => {
  const pack = {
    currency: "vnd",
    description: null,
    durationKind: "lifetime",
    id: "1",
    limitKey: "maxSeats",
    name: "5 seats",
    quantity: 5,
    unitAmountCents: 500_000,
  }

  test.each([
    ["a label", { paymentMethod: "Acme Pay" }],
    ["null", { paymentMethod: null }],
    ["no field", {}],
  ])("parses a pack with %s", (_name, patch) => {
    const body = { packs: [{ ...pack, ...patch }] }

    expect(licensePacksResponseSchema.parse(body)).toEqual(body)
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

describe("licenseAdminService.getOverview limit rows", () => {
  test("reuses limit rows the caller already computed", async () => {
    const limitRows = [{ metric: "workspaces" }] as never

    const overview = await licenseAdminService.getOverview({ limitRows })

    expect(overview.limits).toBe(limitRows)
  })
})

describe("licenseAdminService.redeemCode", () => {
  const vendorAnswers = (body: unknown, status = 200) => {
    const fetchMock = vi.fn(async () => Response.json(body, { status }))
    vi.stubGlobal("fetch", fetchMock)
    return fetchMock
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("sends the trimmed code with the license key and stores the new token", async () => {
    const fetchMock = vendorAnswers({ token: " new-token " })
    mocks.current = valid()
    mocks.verify
      .mockResolvedValueOnce(valid({ issuedAt: "2025-01-01T00:00:00Z" }))
      .mockResolvedValueOnce(valid({ issuedAt: "2026-02-01T00:00:00Z" }))

    await expect(licenseAdminService.redeemCode("  CODE-1 ")).resolves.toEqual({
      status: "redeemed",
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe("https://licenses.test/api/licenses/redeem")
    expect(JSON.parse(init.body as string)).toEqual({
      token: "env-token",
      code: "CODE-1",
    })
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ token: "new-token" }),
    )
  })

  test("a returned token that is already in use still counts as redeemed", async () => {
    vendorAnswers({ token: "same-token" })
    mocks.verify
      .mockResolvedValueOnce(valid())
      .mockResolvedValueOnce(valid({ issuedAt: "2025-12-01T00:00:00Z" }))

    await expect(licenseAdminService.redeemCode("CODE")).resolves.toEqual({
      status: "redeemed",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a returned token of another license is not stored, but the code counts as redeemed", async () => {
    vendorAnswers({ token: "foreign" })
    mocks.verify
      .mockResolvedValueOnce(valid())
      .mockResolvedValueOnce(valid({ licenseId: "other" }))

    await expect(licenseAdminService.redeemCode("CODE")).resolves.toEqual({
      status: "redeemed",
      stored: false,
      reason: "different_license",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("an answer without a token is redeemed with nothing to store", async () => {
    vendorAnswers({ token: null })

    await expect(licenseAdminService.redeemCode("CODE")).resolves.toEqual({
      status: "redeemed",
    })
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  test("a vendor refusal passes through", async () => {
    vendorAnswers({ error: "code_already_used" }, 409)

    await expect(licenseAdminService.redeemCode("CODE")).resolves.toEqual({
      status: "failed",
      reason: "vendor_error",
      detail: "code_already_used",
    })
  })
})

describe("licenseAdminService on an activated deployment (no LICENSE_KEY)", () => {
  beforeEach(() => {
    mocks.licenseKey = undefined
    mocks.anchorLicenseId = "l1"
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("redeems with the stored anchor token and stores the new one", async () => {
    const fetchMock = vi.fn(async () => Response.json({ token: "climbed" }))
    vi.stubGlobal("fetch", fetchMock)
    mocks.current = valid()
    mocks.verify
      .mockResolvedValueOnce(valid({ issuedAt: "2025-01-01T00:00:00Z" }))
      .mockResolvedValueOnce(valid({ issuedAt: "2026-02-01T00:00:00Z" }))

    await expect(licenseAdminService.redeemCode("CODE")).resolves.toEqual({
      status: "redeemed",
    })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({
      token: "anchor-token",
      code: "CODE",
    })
    expect(mocks.verify.mock.calls[0]?.[0]).toBe("anchor-token")
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ token: "climbed" }),
    )
  })
})

describe("licenseAdminService.activateWithCode", () => {
  const INPUT = {
    codes: ["CODE-1", "code-2", "CODE-3"],
    customerEmail: "admin@acme.test",
    customerName: "Acme Admin",
  }
  const vendorAnswers = (body: unknown, status = 200) => {
    const fetchMock = vi.fn(async () => Response.json(body, { status }))
    vi.stubGlobal("fetch", fetchMock)
    return fetchMock
  }
  const ACTIVATED = {
    token: "signed",
    licenseId: "l1",
    alreadyActivated: false,
  }

  beforeEach(() => {
    mocks.licenseKey = undefined
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("sends the code and identity, pins the anchor and drops the cache", async () => {
    const fetchMock = vendorAnswers(ACTIVATED)
    mocks.verify.mockResolvedValueOnce(valid())

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "activated",
      expiresAt: "2026-03-01T00:00:00Z",
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe("https://licenses.test/api/licenses/activate")
    expect(JSON.parse(init.body as string)).toEqual({
      codes: ["CODE-1", "code-2", "CODE-3"],
      installationId: "inst",
      customerEmail: "admin@acme.test",
      customerName: "Acme Admin",
    })
    expect(mocks.claimAnchor).toHaveBeenCalledWith("l1")
    expect(mocks.upsert).toHaveBeenCalledWith({
      licenseId: "l1",
      token: "signed",
      expiresAt: new Date("2026-03-01T00:00:00Z"),
    })
    expect(mocks.invalidateLicenseCache).toHaveBeenCalled()
  })

  test.each([
    ["LICENSE_KEY is set", "env-token", undefined],
    ["an anchor exists", undefined, "l1"],
  ])("refuses when %s without calling the vendor", async (_name, key, anchor) => {
    mocks.licenseKey = key
    mocks.anchorLicenseId = anchor
    mocks.verify.mockResolvedValue(valid())
    const fetchMock = vendorAnswers(ACTIVATED)

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "rejected",
      reason: "already_activated",
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const NOT_STORED = { status: "activated", stored: false, licenseId: "l1" }

  test("a lost anchor claim reports the spent codes' license", async () => {
    vendorAnswers(ACTIVATED)
    mocks.verify.mockResolvedValueOnce(valid())
    mocks.claimAnchor.mockResolvedValueOnce({ status: "already_activated" })

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      ...NOT_STORED,
      reason: "already_activated",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a failed anchor claim is reported as not stored, and a retry succeeds", async () => {
    vendorAnswers(ACTIVATED)
    mocks.verify.mockResolvedValue(valid())
    mocks.claimAnchor.mockRejectedValueOnce(new Error("db down"))

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      ...NOT_STORED,
      reason: "store_failed",
    })

    vendorAnswers(ACTIVATED)
    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "activated",
      expiresAt: "2026-03-01T00:00:00Z",
    })
  })

  test.each([
    ["has no stored token", undefined],
    ["has a token that does not verify", valid({ state: "invalid" })],
  ])("activates again when the anchor %s", async (name, anchorStatus) => {
    mocks.anchorLicenseId = "l1"
    vendorAnswers(ACTIVATED)
    if (anchorStatus) {
      mocks.verify.mockResolvedValueOnce(anchorStatus)
    } else {
      mocks.noStoredToken = true
    }
    mocks.verify.mockResolvedValueOnce(valid())

    await expect(
      licenseAdminService.activateWithCode(INPUT),
    ).resolves.toMatchObject({ status: "activated" })
    expect(mocks.upsert, name).toHaveBeenCalled()
  })

  test("passes a vendor refusal through", async () => {
    vendorAnswers({ error: "not_a_tier_code" }, 409)

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "failed",
      reason: "vendor_error",
      detail: "not_a_tier_code",
    })
    expect(mocks.claimAnchor).not.toHaveBeenCalled()
  })

  test("keeps the minimum and the failing codes from a vendor refusal", async () => {
    vendorAnswers(
      {
        error: "below_minimum_tier",
        minimum: 3,
        have: 2,
        failures: [{ code: "code-2", reason: "void" }, { nope: true }],
      },
      409,
    )

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "failed",
      reason: "vendor_error",
      detail: "below_minimum_tier",
      minimum: 3,
      have: 2,
      failures: [{ code: "code-2", reason: "void" }],
    })
  })

  test.each([
    // A cloud-tier token also verifies as invalid under the enterprise tiers.
    ["does not verify", valid({ state: "invalid" })],
    ["names another license", valid({ licenseId: "other" })],
    ["has no expiry", valid({ expiresAt: null })],
  ])("does not store a returned token that %s", async (_name, verified) => {
    vendorAnswers(ACTIVATED)
    mocks.verify.mockResolvedValueOnce(verified)

    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      ...NOT_STORED,
      reason: "invalid_token",
    })
    expect(mocks.verify).toHaveBeenCalledWith("signed", expect.anything(), {
      allowedTiers: ["enterprise"],
    })
    expect(mocks.claimAnchor).not.toHaveBeenCalled()
  })

  test("needs the enterprise edition and a refresh channel", async () => {
    mocks.edition = "community"
    await expect(
      licenseAdminService.activateWithCode(INPUT),
    ).resolves.toMatchObject({ reason: "not_enterprise" })
    mocks.edition = "enterprise"
    mocks.refreshEnabled = false
    await expect(licenseAdminService.activateWithCode(INPUT)).resolves.toEqual({
      status: "failed",
      reason: "not_online",
    })
  })
})
