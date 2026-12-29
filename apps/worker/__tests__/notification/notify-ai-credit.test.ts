// @vitest-environment node
import type {
  AiCreditAlert,
  NotificationJobData,
  NotificationJobNotifyAiCredit,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const PLATFORM_HOST = "platform.example"
const SHOP_HOST = "chat.shop.example"
const PLATFORM_TRACE = /chatbotx|platform\.example|aha\.chat|\/brand\/logo_/i

const mocks = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BUILDER_URL = "https://platform.example"
  process.env.NEXT_PUBLIC_STORAGE_URL = "https://cdn.platform.example"
  process.env.SMTP_SERVER = "smtp://platform-smtp.example:25"
  process.env.SMTP_FROM = "noreply@platform.example"
  return {
    sendMail: vi.fn(),
    createTransport: vi.fn(),
    sendPush: vi.fn(),
    findUser: vi.fn(),
    findWorkspace: vi.fn(),
    findDeviceTokens: vi.fn(),
    findTenant: vi.fn(),
    findDomain: vi.fn(),
    selectCredential: vi.fn(),
    decrypt: vi.fn(),
    hasLicenseFeature: vi.fn(),
    guard: vi.fn(),
    release: vi.fn(),
    createQueueWorker: vi.fn(),
    logJobFailed: vi.fn(),
  }
})

vi.mock("@chatbotx.io/mail/transport", () => ({
  createSmtpTransporter: mocks.createTransport,
}))
vi.mock("expo-server-sdk", () => ({
  Expo: class {
    static isExpoPushToken = () => true
    chunkPushNotifications = (messages: unknown[]) => [messages]
    sendPushNotificationsAsync = mocks.sendPush
  },
}))
vi.mock("../../src/env", () => ({
  env: { EXPO_PUSH_ENABLED: true, NOTIFICATION_WORKER_CONCURRENCY: 1 },
}))
vi.mock("../../src/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock("../../src/lib/shutdown", () => ({
  runWorker: (_name: string, start: () => void) => start(),
}))
vi.mock("../../src/lib/create-queue-worker", () => ({
  createQueueWorker: mocks.createQueueWorker,
  logJobFailed: mocks.logJobFailed,
}))

// The sender decision runs for real (tenant, custom domain, SMTP, branding);
// only the rows it reads are faked.
vi.mock("@chatbotx.io/redis", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, read: () => Promise<unknown>) => read(),
}))
vi.mock("@chatbotx.io/encryption", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/encryption")>()),
  encryptUtils: { decryptObject: mocks.decrypt },
}))
vi.mock("@chatbotx.io/database/client", async (importActual) => {
  const query = {
    from: () => query,
    where: () => query,
    limit: () => mocks.selectCredential(),
  }
  return {
    ...(await importActual<typeof import("@chatbotx.io/database/client")>()),
    db: {
      select: () => query,
      query: {
        tenantModel: { findFirst: mocks.findTenant },
        customDomainModel: { findFirst: mocks.findDomain },
        tenantHelpItemModel: { findMany: async () => [] },
      },
    },
  }
})
vi.mock("@chatbotx.io/business", async () => {
  const [settings, smtp, tenant] = await Promise.all([
    vi.importActual<typeof import("@chatbotx.io/business/platform/settings")>(
      "@chatbotx.io/business/platform/settings",
    ),
    vi.importActual<typeof import("@chatbotx.io/business/platform/smtp")>(
      "@chatbotx.io/business/platform/smtp",
    ),
    vi.importActual<typeof import("@chatbotx.io/business/tenant")>(
      "@chatbotx.io/business/tenant",
    ),
  ])
  return {
    resolvePlatformSettings: settings.resolvePlatformSettings,
    resolveServingHost: settings.resolveServingHost,
    resolveTenantSmtp: smtp.resolveTenantSmtp,
    tenantService: tenant.tenantService,
    hasLicenseFeature: mocks.hasLicenseFeature,
    withBlockedOwnerGuard: mocks.guard,
    userService: { findById: mocks.findUser },
    workspaceService: { find: mocks.findWorkspace },
    deviceTokenService: {
      findByUserIds: mocks.findDeviceTokens,
      deleteByTokens: vi.fn(),
    },
  }
})
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  LOW_AI_CREDIT_THRESHOLD: 500,
  releaseAiCreditAlert: mocks.release,
}))

const { platformCredentialService } = await import(
  "@chatbotx.io/business/platform-credential"
)
await import("../../src/notification/worker")
const [, processJob, workerOptions] = mocks.createQueueWorker.mock.calls[0] as [
  string,
  (job: Job<NotificationJobData>) => Promise<void>,
  {
    onFailed: (
      job: Job<NotificationJobData> | undefined,
      err: Error,
    ) => Promise<void>
  },
]

type Data = NotificationJobNotifyAiCredit["data"]
const job = (channel: Data["channel"], alert: AiCreditAlert = "low") =>
  ({
    data: {
      type: "notifyAiCredit",
      data: { workspaceId: "ws-1", ownerId: "owner-1", alert, channel },
    },
  }) as Job<NotificationJobData>

const keyJob = (channel: Data["channel"]) =>
  ({
    data: {
      type: "notifyAiCredit",
      data: {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        alert: "keyRejected",
        channel,
        keyId: "openaiCompatible:9",
        keyName: "Tom & Co",
      },
    },
  }) as Job<NotificationJobData>

const smtpConfig = {
  host: "smtp.shop.example",
  port: 465,
  username: "u",
  password: "p",
  fromEmail: "hello@shop.example",
  fromName: "Shop Mailer",
}
const shopTenant = (overrides: Record<string, unknown> = {}) => ({
  id: "7",
  ownerId: "reseller-1",
  status: "active",
  brandName: "Shop Chat",
  logoLightPath: "brand/shop.png",
  storageUrl: null,
  ...overrides,
})
const credential = (overrides: Record<string, unknown> = {}) => ({
  id: "cred-1",
  userId: "reseller-1",
  type: "smtp",
  usePlatformCredential: false,
  value: { v: 1, kid: "k", iv: "i", text: "x", tag: "t" },
  ...overrides,
})

const sentMail = () => {
  expect(mocks.sendMail).toHaveBeenCalledTimes(1)
  return mocks.sendMail.mock.calls[0]?.[0] as {
    from: string
    to: string
    subject: string
    html: string
  }
}
const expectNoPlatformTrace = (mail: ReturnType<typeof sentMail>) => {
  expect(JSON.stringify(mail)).not.toMatch(PLATFORM_TRACE)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.createTransport.mockReturnValue({ sendMail: mocks.sendMail })
  mocks.guard.mockImplementation((_id: string, run: () => Promise<void>) =>
    run(),
  )
  mocks.sendPush.mockResolvedValue([{ status: "ok" }])
  mocks.findDeviceTokens.mockResolvedValue([{ token: "Expo[a]" }])
  mocks.findWorkspace.mockResolvedValue({ language: "en" })
  mocks.hasLicenseFeature.mockResolvedValue(true)
  mocks.findUser.mockResolvedValue({
    id: "owner-1",
    email: "customer@example.org",
    tenantId: "7",
  })
  mocks.findTenant.mockResolvedValue(shopTenant())
  mocks.findDomain.mockResolvedValue({ tenantId: "7", domain: SHOP_HOST })
  mocks.selectCredential.mockResolvedValue([credential()])
  mocks.decrypt.mockResolvedValue(smtpConfig)
})

describe("push", () => {
  test("goes to the wallet owner in the workspace language, and sends no email", async () => {
    mocks.findWorkspace.mockResolvedValue({ language: "vi" })
    await processJob(job("push"))

    expect(mocks.findDeviceTokens).toHaveBeenCalledWith({
      userIds: ["owner-1"],
    })
    expect(mocks.sendPush.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        title: "Sắp hết AI credit",
        body: expect.stringContaining("500"),
        data: { workspaceId: "ws-1", alert: "low" },
      }),
    ])
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("the out-of-credit alert has its own text", async () => {
    await processJob(job("push", "exhausted"))
    expect(mocks.sendPush.mock.calls[0]?.[0][0].title).toBe(
      "AI credits have run out",
    )
  })
})

describe("a sub-account whose reseller has no SMTP of their own", () => {
  test.each([
    ["no credential row", () => mocks.selectCredential.mockResolvedValue([])],
    [
      "a row that delegates to the platform credential",
      () =>
        mocks.selectCredential.mockResolvedValue([
          credential({ usePlatformCredential: true }),
        ]),
    ],
  ])("gets the push only: %s", async (_name, arrange) => {
    arrange()
    await processJob(job("push"))
    await processJob(job("email"))

    expect(mocks.sendPush).toHaveBeenCalledTimes(1)
    expect(mocks.createTransport).not.toHaveBeenCalled()
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("only the tenant owner's own SMTP credential is looked up", async () => {
    const lookup = vi.spyOn(platformCredentialService, "findDecryptedForUser")
    const platformLookup = vi.spyOn(
      platformCredentialService,
      "findDecryptedPlatform",
    )
    await processJob(job("email"))

    expect(lookup).toHaveBeenCalledExactlyOnceWith({
      userId: "reseller-1",
      type: "smtp",
      requireOwnCredential: true,
      strict: true,
    })
    expect(platformLookup).not.toHaveBeenCalled()
  })

  test("a tenant without an owner sends no email", async () => {
    mocks.findTenant.mockResolvedValue(shopTenant({ ownerId: null }))
    await processJob(job("email"))
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("a credential that cannot be read fails the job instead of counting as missing", async () => {
    mocks.selectCredential.mockRejectedValue(new Error("db down"))
    await expect(processJob(job("email"))).rejects.toThrow("db down")

    mocks.selectCredential.mockResolvedValue([credential()])
    mocks.decrypt.mockRejectedValue(new Error("bad tag"))
    await expect(processJob(job("email"))).rejects.toThrow("bad tag")
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })
})

describe("a sub-account's email", () => {
  test("carries the reseller's sender, name, logo and link, and nothing of the platform", async () => {
    await processJob(job("email"))

    const mail = sentMail()
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.shop.example" }),
    )
    expect(mail.to).toBe("customer@example.org")
    expect(mail.from).toBe('"Shop Mailer" <hello@shop.example>')
    expect(mail.html).toContain("Shop Chat Team")
    expect(mail.html).toContain(
      `src="https://${SHOP_HOST}/storage/brand/shop.png"`,
    )
    expect(mail.html).toContain(`href="https://${SHOP_HOST}/?tab=ai-credit"`)
    expectNoPlatformTrace(mail)
  })

  test("without a brand name or logo uses the SMTP name and leaves the logo out", async () => {
    mocks.findTenant.mockResolvedValue(
      shopTenant({ brandName: null, logoLightPath: null }),
    )
    await processJob(job("email"))

    const mail = sentMail()
    expect(mail.html).toContain("Shop Mailer Team")
    expect(mail.html).not.toContain("<img")
    expectNoPlatformTrace(mail)
  })

  test("with no name anywhere signs with the reseller's domain", async () => {
    mocks.findTenant.mockResolvedValue(shopTenant({ brandName: null }))
    mocks.decrypt.mockResolvedValue({ ...smtpConfig, fromName: undefined })
    await processJob(job("email"))

    const mail = sentMail()
    expect(mail.html).toContain(`${SHOP_HOST} Team`)
    expectNoPlatformTrace(mail)
  })

  test("without the custom branding license uses the SMTP name and no logo", async () => {
    mocks.hasLicenseFeature.mockResolvedValue(false)
    await processJob(job("email"))

    const mail = sentMail()
    expect(mail.html).toContain("Shop Mailer Team")
    expect(mail.html).not.toContain("Shop Chat")
    expect(mail.html).not.toContain("<img")
    expectNoPlatformTrace(mail)
  })

  test("takes the logo from the reseller's own storage, path included", async () => {
    mocks.findTenant.mockResolvedValue(
      shopTenant({ storageUrl: "https://cdn.shop.example/files" }),
    )
    await processJob(job("email"))
    expect(sentMail().html).toContain(
      'src="https://cdn.shop.example/files/brand/shop.png"',
    )
  })

  test("is written in the workspace language", async () => {
    mocks.findWorkspace.mockResolvedValue({ language: "vi" })
    await processJob(job("email"))

    const mail = sentMail()
    expect(mail.subject).toBe("Sắp hết AI credit")
    expect(mail.html).toContain("Xem AI credit")
  })

  test("a refused send fails the job so it is retried", async () => {
    mocks.sendMail.mockRejectedValue(new Error("smtp down"))
    await expect(processJob(job("email"))).rejects.toThrow("smtp down")
  })

  test.each([
    ["no active custom domain", () => mocks.findDomain.mockResolvedValue(null)],
    [
      "a suspended tenant",
      () =>
        mocks.findTenant.mockResolvedValue(shopTenant({ status: "suspended" })),
    ],
  ])("is not sent with %s", async (_name, arrange) => {
    arrange()
    await processJob(job("email"))
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })
})

describe("a root-tenant owner's email", () => {
  beforeEach(() => {
    mocks.findUser.mockResolvedValue({
      id: "owner-1",
      email: "customer@example.org",
      tenantId: "1",
    })
  })

  test("uses the platform SMTP and links to the platform", async () => {
    mocks.selectCredential.mockResolvedValue([credential({ userId: null })])
    await processJob(job("email", "exhausted"))

    const mail = sentMail()
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.shop.example" }),
    )
    expect(mail.subject).toBe("AI credits have run out")
    expect(mail.html).toContain(`https://${PLATFORM_HOST}/?tab=ai-credit`)
    expect(mail.html).toContain(
      `src="https://${PLATFORM_HOST}/brand/logo_white.svg"`,
    )
  })

  test("a platform credential that cannot be read fails the job instead of using the env SMTP", async () => {
    mocks.selectCredential.mockRejectedValue(new Error("db down"))
    await expect(processJob(job("email"))).rejects.toThrow("db down")
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("falls back to the env SMTP, and is skipped when that is not configured", async () => {
    mocks.selectCredential.mockResolvedValue([])
    await processJob(job("email"))
    expect(sentMail().from).toBe("noreply@platform.example")

    vi.stubEnv("SMTP_SERVER", "")
    mocks.sendMail.mockClear()
    await processJob(job("email"))
    vi.unstubAllEnvs()
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("is not sent to a Facebook placeholder address", async () => {
    mocks.findUser.mockResolvedValue({
      id: "owner-1",
      email: "fb-1@facebook.placeholder.invalid",
      tenantId: "1",
    })
    await processJob(job("email"))
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })
})

describe("a rejected key", () => {
  test("push names the key, in the workspace language", async () => {
    mocks.findWorkspace.mockResolvedValue({ language: "vi" })
    await processJob(keyJob("push"))

    expect(mocks.findDeviceTokens).toHaveBeenCalledWith({
      userIds: ["owner-1"],
    })
    expect(mocks.sendPush.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        title: "Key AI bị từ chối",
        body: expect.stringContaining("Tom & Co"),
        data: { workspaceId: "ws-1", alert: "keyRejected" },
      }),
    ])
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("email comes from the reseller and links to the workspace's AI keys", async () => {
    await processJob(keyJob("email"))

    const mail = sentMail()
    expect(mail.from).toBe('"Shop Mailer" <hello@shop.example>')
    expect(mail.subject).toBe("An AI key was rejected")
    expect(mail.html).toContain("Tom &amp; Co")
    expect(mail.html).toContain(
      `href="https://${SHOP_HOST}/space/ws-1/settings/integrations"`,
    )
    expectNoPlatformTrace(mail)
  })

  test("a reseller without SMTP: push only", async () => {
    mocks.selectCredential.mockResolvedValue([])
    await processJob(keyJob("push"))
    await processJob(keyJob("email"))

    expect(mocks.sendPush).toHaveBeenCalledTimes(1)
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })
})

describe("worker wiring", () => {
  test("nothing is sent for a frozen workspace", async () => {
    mocks.guard.mockResolvedValue(undefined)
    await processJob(job("push"))
    await processJob(job("email"))

    expect(mocks.guard).toHaveBeenCalledWith("ws-1", expect.any(Function))
    expect(mocks.sendPush).not.toHaveBeenCalled()
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("the 24-hour hold is given back only after the last attempt failed", async () => {
    const failed = (attemptsMade: number) =>
      ({
        ...job("email"),
        attemptsMade,
        opts: { attempts: 8 },
      }) as Job<NotificationJobData>

    await workerOptions.onFailed(failed(7), new Error("smtp down"))
    expect(mocks.release).not.toHaveBeenCalled()

    await workerOptions.onFailed(failed(8), new Error("smtp down"))
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      alert: "low",
      channel: "email",
    })
  })
  test("every failed notification job is logged, and only a credit alert is released", async () => {
    const err = new Error("boom")
    const credit = {
      ...job("push"),
      attemptsMade: 1,
      opts: { attempts: 8 },
    } as Job<NotificationJobData>
    const order = {
      data: {
        type: "notifyNewOrder",
        data: { workspaceId: "ws-1", orderId: "o-1" },
      },
      attemptsMade: 2,
      opts: { attempts: 2 },
    } as Job<NotificationJobData>

    await workerOptions.onFailed(credit, err)
    await workerOptions.onFailed(order, err)

    expect(mocks.logJobFailed.mock.calls).toEqual([
      ["notification", credit, err],
      ["notification", order, err],
    ])
    expect(mocks.release).not.toHaveBeenCalled()
  })
})
