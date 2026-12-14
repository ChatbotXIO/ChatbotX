import { describe, expect, test, vi } from "vitest"
import type { DeploymentLimitRow } from "../src/enterprise/license/deployment-usage"
import type { LicenseStatus } from "../src/enterprise/license/service"

// `selectLicenseNotices` is pure; stub the DB-backed modules it sits beside.
vi.mock("../src/enterprise/license/deployment-usage", () => ({
  getDeploymentLimitRows: vi.fn(),
  getLastLicenseRefresh: vi.fn(),
}))
vi.mock("../src/enterprise/license/service", () => ({
  getLicenseStatus: vi.fn(),
  LICENSE_GRACE_PERIOD_DAYS: 14,
}))
vi.mock("../src/keys", () => ({ isEnterprise: () => true }))

const { getLicenseNotices, selectLicenseNotices } = await import(
  "../src/enterprise/license/notices"
)
const { getLastLicenseRefresh } = await import(
  "../src/enterprise/license/deployment-usage"
)
const { getLicenseStatus } = await import("../src/enterprise/license/service")

const NOW = new Date("2026-12-11T12:00:00.000Z")
const DAY = 24 * 60 * 60 * 1000
const daysFromNow = (days: number) =>
  new Date(NOW.getTime() + days * DAY).toISOString()

const license = (overrides: Partial<LicenseStatus> = {}): LicenseStatus => ({
  customerName: "Acme",
  daysRemaining: null,
  delivery: "online",
  error: null,
  expiresAt: daysFromNow(20),
  features: ["sso"],
  graceEndsAt: daysFromNow(34),
  issuedAt: daysFromNow(-10),
  keyId: "k1",
  licenseEndsAt: daysFromNow(200),
  licenseId: "lic-1",
  limitPolicies: null,
  limits: null,
  state: "valid",
  tier: "enterprise",
  ...overrides,
})

const row = (overrides: Partial<DeploymentLimitRow>): DeploymentLimitRow => ({
  enforced: true,
  hardCeiling: 12,
  health: "ok",
  key: "maxWorkspaces",
  limit: 10,
  metric: "workspaces",
  used: 1,
  warnAt: 8,
  ...overrides,
})

const select = (
  overrides: Partial<Parameters<typeof selectLicenseNotices>[0]> = {},
) =>
  selectLicenseNotices({
    lastRefresh: null,
    license: license(),
    limitRows: [],
    now: NOW,
    ...overrides,
  })

describe("selectLicenseNotices — expiry", () => {
  test("no notice for a valid license far from its end", () => {
    expect(select()).toEqual([])
  })

  test.each([
    [30, 30],
    [20, 30],
    [14, 14],
    [10, 14],
    [7, 7],
    [1, 7],
  ])("%i days left crosses the %i-day threshold", (daysLeft, threshold) => {
    const [notice] = select({
      license: license({ licenseEndsAt: daysFromNow(daysLeft) }),
    })
    expect(notice).toMatchObject({ kind: "expiring", thresholdDays: threshold })
    expect(notice?.dedupeKey).toContain(`:${threshold}`)
  })

  test("31 days left is not yet expiring", () => {
    expect(
      select({ license: license({ licenseEndsAt: daysFromNow(31) }) }),
    ).toEqual([])
  })

  test("the expiring notice says when SSO stops (contract end + grace)", () => {
    const [notice] = select({
      license: license({ licenseEndsAt: daysFromNow(10) }),
    })
    expect(notice).toMatchObject({ graceEndsAt: daysFromNow(24) })
  })

  test("a lifetime license (no end) never expires", () => {
    expect(select({ license: license({ licenseEndsAt: null }) })).toEqual([])
  })

  test("grace and expired states give their own notice", () => {
    expect(
      select({
        license: license({ state: "grace", licenseEndsAt: daysFromNow(-3) }),
      }),
    ).toEqual([
      expect.objectContaining({ kind: "grace", severity: "critical" }),
    ])
    expect(
      select({
        license: license({ state: "expired", licenseEndsAt: daysFromNow(-30) }),
      }),
    ).toEqual([expect.objectContaining({ kind: "expired" })])
  })

  test("missing and invalid licenses give no notice", () => {
    expect(select({ license: license({ state: "missing" }) })).toEqual([])
    expect(select({ license: license({ state: "invalid" }) })).toEqual([])
  })
})

describe("selectLicenseNotices — refresh", () => {
  const failed = (lastSuccessAt: string | null) => ({
    at: NOW.toISOString(),
    outcome: "failed:requestFailed",
    lastSuccessAt,
  })

  test("fires once the last success is 24 h old", () => {
    expect(
      select({ lastRefresh: failed(daysFromNow(-1)) }).map((n) => n.kind),
    ).toEqual(["refreshFailing"])
  })

  test("stays quiet under 24 h", () => {
    expect(
      select({
        lastRefresh: failed(
          new Date(NOW.getTime() - DAY + 60_000).toISOString(),
        ),
      }),
    ).toEqual([])
  })

  test("never succeeded: the streak starts at the token's issue time", () => {
    const [notice] = select({ lastRefresh: failed(null) })
    expect(notice).toMatchObject({
      kind: "refreshFailing",
      failingSince: daysFromNow(-10),
    })
  })

  test("an offline license never refreshes, so never fails", () => {
    expect(
      select({
        license: license({ delivery: "offline" }),
        lastRefresh: failed(daysFromNow(-5)),
      }),
    ).toEqual([])
  })

  test("a successful last refresh is not failing", () => {
    expect(
      select({
        lastRefresh: {
          at: NOW.toISOString(),
          outcome: "unchanged",
          lastSuccessAt: daysFromNow(-5),
        },
      }),
    ).toEqual([])
  })
})

describe("selectLicenseNotices — limits", () => {
  test("warn and blocked rows give one notice each, blocked first", () => {
    const notices = select({
      limitRows: [
        row({ health: "warn", metric: "channels", used: 9 }),
        row({ health: "blocked", metric: "workspaces", used: 12 }),
        row({ health: "ok", metric: "mac" }),
      ],
    })
    expect(notices.map((n) => [n.kind, "metric" in n && n.metric])).toEqual([
      ["limitBlocked", "workspaces"],
      ["limitWarn", "channels"],
    ])
    expect(notices[0]?.dedupeKey).toBe("limitBlocked:lic-1:workspaces:2026-12")
  })

  test("a non-enforced row (expired license) never notifies", () => {
    expect(
      select({ limitRows: [row({ enforced: false, health: "blocked" })] }),
    ).toEqual([])
  })
})

describe("getLicenseNotices — last refresh read (R3)", () => {
  test("an offline license never reads the last refresh", async () => {
    vi.mocked(getLicenseStatus).mockResolvedValue(
      license({ delivery: "offline" }),
    )
    const lastRefresh = vi.fn(async () => null)

    await getLicenseNotices({ now: NOW, limitRows: [], lastRefresh })

    expect(lastRefresh).not.toHaveBeenCalled()
    expect(getLastLicenseRefresh).not.toHaveBeenCalled()
  })

  test("an online license uses the caller's read", async () => {
    vi.mocked(getLicenseStatus).mockResolvedValue(license())
    const lastRefresh = vi.fn(async () => ({
      outcome: "failed:http_500",
      at: daysFromNow(-2),
      lastSuccessAt: daysFromNow(-3),
    }))

    const notices = await getLicenseNotices({
      now: NOW,
      limitRows: [],
      lastRefresh,
    })

    expect(lastRefresh).toHaveBeenCalledTimes(1)
    expect(getLastLicenseRefresh).not.toHaveBeenCalled()
    expect(notices.map((n) => n.kind)).toContain("refreshFailing")
  })
})
