import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// The R1 rule of `ads-access-first-plan.md` (checks an-toan-3, quyen-7): with
// the project's report reads at their daily cap, conversion uploads still go
// out, by both upload methods. The real read counter runs on a fake Redis that
// is already full; the upload path runs for real with Google faked.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  claimForSending: vi.fn(),
  finishSending: vi.fn(),
  finishSendingProcessed: vi.fn(),
  markSendAttempted: vi.fn(),
  releaseClaim: vi.fn(),
  getSetup: vi.fn(),
  buildActionContext: vi.fn(),
  resolveDeveloperToken: vi.fn(),
  runAction: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    getAll: (keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(
          keys.map((key) => [key, mocks.counts.get(key) ?? 0]),
        ),
      ),
    incrWithWindow: (key: string) => {
      const next = (mocks.counts.get(key) ?? 0) + 1
      mocks.counts.set(key, next)
      return Promise.resolve(next)
    },
    incrementCounter: (key: string, delta: number) => {
      const next = (mocks.counts.get(key) ?? 0) + delta
      mocks.counts.set(key, next)
      return Promise.resolve(next)
    },
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  googleAdsConversionEventRepository: {
    claimForSending: mocks.claimForSending,
    finishSending: mocks.finishSending,
    finishSendingProcessed: mocks.finishSendingProcessed,
    markSendAttempted: mocks.markSendAttempted,
    releaseClaim: mocks.releaseClaim,
  },
}))
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-google-ads")
  >()),
  integration: { runAction: mocks.runAction },
}))
vi.mock("../src/error-log/service", () => ({ logProviderError: vi.fn() }))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: mocks.getSetup,
    buildActionContext: mocks.buildActionContext,
    resolveDeveloperToken: mocks.resolveDeveloperToken,
  },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/google-ads/send-queue", () => ({ enqueueSend: vi.fn() }))

const { chargeGoogleReadQuota } = await import(
  "../src/ads-analytics/google-read-quota"
)
const { deliverGoogleAdsConversion } = await import(
  "../src/google-ads/delivery"
)

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const EXPLORER_CAP = 2304

const makeEvent = (uploadMethod: "legacy" | "dataManager") => ({
  id: "evt-1",
  workspaceId: "ws-1",
  attempt: 0,
  customerId: "1112223333",
  conversionCustomerId: "7778889999",
  conversionActionId: "999",
  transactionId: "gads-999-order-1",
  clickIdType: "gclid",
  clickId: "GCLID-1",
  googleClickReceivedAt: new Date(Date.now() - 2 * DAY),
  occurredAt: new Date(Date.now() - DAY),
  lookbackWindowDays: 30,
  value: "12.50",
  currency: "USD",
  uploadMethod,
  processingDetail: null,
})

/** The credential's and the workspace's counters in the current hour, both full. */
function fillReadBudget(): void {
  const hour = Math.floor(Date.now() / HOUR)
  mocks.counts.set(`ads:google:read-quota:cred-1:${hour}`, EXPLORER_CAP)
  mocks.counts.set(`ads:google:read-quota:cred-1:ws:ws-1:${hour}`, EXPLORER_CAP)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.counts.clear()
  fillReadBudget()
  mocks.getSetup.mockResolvedValue({
    readiness: "ready",
    connection: { status: "active" },
    integration: {
      customerId: "1112223333",
      loginCustomerId: "4445556666",
      conversionCustomerId: "7778889999",
      acceptedCustomerDataTerms: true,
      auth: { metadata: {} },
    },
  })
  mocks.buildActionContext.mockResolvedValue({ ctx: true })
  mocks.resolveDeveloperToken.mockResolvedValue({
    kind: "available",
    developerToken: "dev",
    credentialId: "cred-1",
    accessLevel: "explorer",
  })
  mocks.markSendAttempted.mockImplementation((input) =>
    Promise.resolve({
      ...makeEvent("legacy"),
      attempt: input.attempt,
      processingDetail: { sendAttemptedAt: "2026-12-24T00:00:00.000Z" },
    }),
  )
  mocks.finishSending.mockResolvedValue({ id: "evt-1" })
  mocks.finishSendingProcessed.mockResolvedValue({ id: "evt-1" })
})

const deliver = () =>
  deliverGoogleAdsConversion({
    eventId: "evt-1",
    workspaceId: "ws-1",
    attempt: 0,
    isLastInJobAttempt: false,
  })

describe("report reads at their daily cap", () => {
  test("the cap is reached: a report read is refused", async () => {
    await expect(
      chargeGoogleReadQuota({
        credentialId: "cred-1",
        workspaceId: "ws-1",
        accessLevel: "explorer",
      }),
    ).resolves.toMatchObject({ allowed: false })
  })

  test("a Data Manager upload still goes out, and the counters do not move", async () => {
    const before = new Map(mocks.counts)
    mocks.claimForSending.mockResolvedValue(makeEvent("dataManager"))
    mocks.runAction.mockResolvedValue({ kind: "accepted", requestId: "dm-1" })

    await deliver()

    expect(mocks.runAction).toHaveBeenCalledWith(
      "ingestEvent",
      expect.objectContaining({
        props: expect.objectContaining({ uploadMethod: "dataManager" }),
      }),
    )
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sent", requestId: "dm-1" }),
    )
    expect(mocks.counts).toEqual(before)
  })

  test("a legacy (Google Ads API) upload still goes out, and the counters do not move", async () => {
    const before = new Map(mocks.counts)
    mocks.claimForSending.mockResolvedValue(makeEvent("legacy"))
    mocks.runAction.mockResolvedValue({
      kind: "completed",
      requestId: "legacy:1",
      fieldWarnings: [],
    })

    await deliver()

    expect(mocks.runAction).toHaveBeenCalledWith(
      "ingestEvent",
      expect.objectContaining({
        props: expect.objectContaining({ uploadMethod: "legacy" }),
      }),
    )
    expect(mocks.finishSendingProcessed).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "legacy:1" }),
    )
    expect(mocks.counts).toEqual(before)
  })
})
