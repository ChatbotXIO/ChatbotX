import { beforeEach, describe, expect, test, vi } from "vitest"
import type { LicenseNotice } from "../src/enterprise/license/notices"

const mocks = vi.hoisted(() => ({
  store: new Map<string, string>(),
  failSetFor: null as string | null,
  failDel: false,
  sendSystemNotice: vi.fn(async () => undefined),
  getEnvSmtpIssue: vi.fn((): string | null => null),
  resolvePlatformSmtpTransport: vi.fn(async () => undefined as unknown),
  listEmailsByRole: vi.fn(async () => ["root@example.com"]),
}))

vi.mock("@chatbotx.io/mail", () => ({
  getEnvSmtpIssue: mocks.getEnvSmtpIssue,
  sendSystemNotice: mocks.sendSystemNotice,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAdminRepository: { listEmailsByRole: mocks.listEmailsByRole },
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: {
    useExisting: () => {
      const client = {
        set: (key: string, value: string, ..._args: unknown[]) => {
          if (mocks.failSetFor && key.endsWith(mocks.failSetFor)) {
            return Promise.reject(new Error("redis down"))
          }
          if (mocks.store.has(key)) {
            return Promise.resolve(null)
          }
          mocks.store.set(key, value)
          return Promise.resolve("OK")
        },
        del: (key: string) => {
          if (mocks.failDel) {
            return Promise.reject(new Error("redis down"))
          }
          return Promise.resolve(mocks.store.delete(key) ? 1 : 0)
        },
        pipeline: () => {
          const calls: Promise<string | null>[] = []
          const pipeline = {
            set: (key: string, value: string, ...args: unknown[]) => {
              calls.push(client.set(key, value, ...args))
              return pipeline
            },
            exec: async () =>
              Promise.all(
                calls.map((call) =>
                  call.then(
                    (reply) => [null, reply] as [null, string | null],
                    (err: Error) => [err, null] as [Error, null],
                  ),
                ),
              ),
          }
          return pipeline
        },
      }
      return Promise.resolve(client)
    },
  },
}))
vi.mock("../src/platform/settings", () => ({
  resolvePlatformSettings: async () => ({
    name: "Acme",
    logoLightUrl: "https://app.example.com/logo.svg",
    appUrl: "https://app.example.com",
  }),
}))
vi.mock("../src/platform/smtp", () => ({
  resolvePlatformSmtpTransport: mocks.resolvePlatformSmtpTransport,
}))
const getLicenseNotices = vi.hoisted(() =>
  vi.fn(async (_options?: unknown) => [] as unknown[]),
)
vi.mock("../src/enterprise/license/notices", () => ({ getLicenseNotices }))

const { licenseNoticeText, notifyLicenseNotices, sendLicenseNoticeEmails } =
  await import("../src/enterprise/license/notice-mail")
const { logger } = await import("../src/logger")

const grace: LicenseNotice = {
  kind: "grace",
  severity: "critical",
  graceEndsAt: "2026-12-25T00:00:00.000Z",
  dedupeKey: "grace:lic-1:2026-12-25T00:00:00.000Z",
}
const blocked: LicenseNotice = {
  kind: "limitBlocked",
  severity: "critical",
  metric: "workspaces",
  used: 12,
  limit: 10,
  dedupeKey: "limitBlocked:lic-1:workspaces:2026-12",
}

beforeEach(() => {
  mocks.store.clear()
  mocks.failSetFor = null
  mocks.failDel = false
  mocks.sendSystemNotice.mockReset()
  mocks.sendSystemNotice.mockResolvedValue(undefined)
  mocks.getEnvSmtpIssue.mockReturnValue(null)
  mocks.resolvePlatformSmtpTransport.mockResolvedValue(undefined)
  mocks.listEmailsByRole.mockResolvedValue(["root@example.com"])
})

describe("sendLicenseNoticeEmails", () => {
  test("two consecutive runs with the same key send one email", async () => {
    await sendLicenseNoticeEmails([grace], ["grace"])
    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(1)
    expect(mocks.sendSystemNotice).toHaveBeenCalledWith(
      "root@example.com",
      expect.objectContaining({
        actionUrl: "https://app.example.com/admin/license",
        message: expect.stringContaining("SSO sign-in"),
      }),
      undefined,
    )
  })

  test("a new key (next threshold or period) sends again", async () => {
    await sendLicenseNoticeEmails([grace], ["grace"])
    await sendLicenseNoticeEmails(
      [{ ...grace, dedupeKey: "grace:lic-2:2027-01-10T00:00:00.000Z" }],
      ["grace"],
    )

    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(2)
  })

  test("only the requested kinds are sent", async () => {
    await sendLicenseNoticeEmails([grace, blocked], ["limitBlocked"])

    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(1)
    expect(mocks.sendSystemNotice).toHaveBeenCalledWith(
      "root@example.com",
      expect.objectContaining({
        subject: "License limit reached: Workspaces",
      }),
      undefined,
    )
  })

  test("a failed send releases its key so the next run retries", async () => {
    mocks.sendSystemNotice.mockRejectedValueOnce(new Error("smtp down"))

    await sendLicenseNoticeEmails([grace], ["grace"])
    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(2)
  })

  test("each super-admin gets the notice once", async () => {
    mocks.listEmailsByRole.mockResolvedValue(["a@example.com", "b@example.com"])

    await sendLicenseNoticeEmails([grace], ["grace"])
    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.listEmailsByRole).toHaveBeenCalledWith("super-admin")
    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(2)
  })

  test("skipped without SMTP (no platform override, no SMTP_SERVER)", async () => {
    mocks.getEnvSmtpIssue.mockReturnValue("missing_server")

    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.sendSystemNotice).not.toHaveBeenCalled()
    expect(mocks.store.size).toBe(0)
  })

  test("the platform SMTP override is used when set", async () => {
    const transport = {
      host: "smtp.acme.com",
      port: 587,
      fromEmail: "x@acme.com",
    }
    mocks.getEnvSmtpIssue.mockReturnValue("missing_server")
    mocks.resolvePlatformSmtpTransport.mockResolvedValue(transport)

    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.sendSystemNotice).toHaveBeenCalledWith(
      "root@example.com",
      expect.any(Object),
      transport,
    )
  })
})

describe("sendLicenseNoticeEmails — partial failures", () => {
  test("a Redis failure for one recipient does not stop the others", async () => {
    mocks.listEmailsByRole.mockResolvedValue(["a@example.com", "b@example.com"])
    mocks.failSetFor = "a@example.com"

    await expect(
      sendLicenseNoticeEmails([grace, blocked], ["grace", "limitBlocked"]),
    ).resolves.toBeUndefined()

    expect(mocks.sendSystemNotice).toHaveBeenCalledTimes(2)
    expect(mocks.sendSystemNotice).toHaveBeenCalledWith(
      "b@example.com",
      expect.any(Object),
      undefined,
    )
  })

  test("a failed key release after a failed send does not throw", async () => {
    mocks.sendSystemNotice.mockRejectedValueOnce(new Error("smtp down"))
    mocks.failDel = true

    await expect(
      sendLicenseNoticeEmails([grace], ["grace"]),
    ).resolves.toBeUndefined()
  })

  test("no recipients sends nothing", async () => {
    mocks.listEmailsByRole.mockResolvedValue([])

    await sendLicenseNoticeEmails([grace], ["grace"])

    expect(mocks.sendSystemNotice).not.toHaveBeenCalled()
  })
})

describe("sendLicenseNoticeEmails — limit notice log", () => {
  test("logs a limit notice once per dedupe key, even without SMTP", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined)
    mocks.getEnvSmtpIssue.mockReturnValue("missing_server")

    await sendLicenseNoticeEmails([blocked, grace], ["limitBlocked", "grace"])
    await sendLicenseNoticeEmails([blocked, grace], ["limitBlocked", "grace"])

    const limitLogs = warn.mock.calls.filter(
      ([, message]) =>
        message ===
        "license: deployment pool usage crossed a license threshold; buy more capacity or contact sales",
    )
    expect(limitLogs).toHaveLength(1)
    expect(limitLogs[0]?.[0]).toMatchObject({
      metric: "workspaces",
      dedupeKey: blocked.dedupeKey,
    })
    expect(mocks.store.has(`license-warn:${blocked.dedupeKey}`)).toBe(true)
    warn.mockRestore()
  })

  test("a limit notice not asked for is neither logged nor sent", async () => {
    await sendLicenseNoticeEmails([blocked], ["grace"])

    expect(mocks.store.size).toBe(0)
  })
})

describe("notifyLicenseNotices", () => {
  test("without limit kinds it never computes the limit rows", async () => {
    await notifyLicenseNotices(["grace", "expired"])

    expect(getLicenseNotices).toHaveBeenCalledWith({ limitRows: [] })
  })

  test("with a limit kind it lets getLicenseNotices compute the limit rows", async () => {
    await notifyLicenseNotices(["limitWarn", "limitBlocked"])

    expect(getLicenseNotices).toHaveBeenCalledWith({})
  })

  test("returns the loaded notices, and [] when loading fails", async () => {
    getLicenseNotices.mockResolvedValueOnce([grace])
    await expect(notifyLicenseNotices(["grace"])).resolves.toEqual([grace])

    getLicenseNotices.mockRejectedValueOnce(new Error("db down"))
    await expect(notifyLicenseNotices(["grace"])).resolves.toEqual([])
  })
})

describe("licenseNoticeText", () => {
  test("expiring and grace texts say SSO sign-in stops at the end of grace", () => {
    const expiring = licenseNoticeText({
      kind: "expiring",
      severity: "warning",
      thresholdDays: 14,
      licenseEndsAt: "2026-12-20T00:00:00.000Z",
      graceEndsAt: "2027-01-03T00:00:00.000Z",
      dedupeKey: "k",
    })
    expect(expiring.message).toContain("SSO sign-in")
    expect(expiring.message).toContain("2027-01-03")
    expect(licenseNoticeText(grace).message).toContain("SSO sign-in")
  })
})
