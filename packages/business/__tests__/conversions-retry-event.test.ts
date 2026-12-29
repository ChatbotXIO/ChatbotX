import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  googleFind: vi.fn(),
  googleRetry: vi.fn(),
  metaRetry: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  googleAdsConversionEventRepository: { findWorkspaceEvent: mocks.googleFind },
}))
vi.mock("../src/google-ads/service", () => ({
  googleAdsConversionService: { retry: mocks.googleRetry },
}))
vi.mock("../src/meta-conversions/retry", () => ({
  retryMetaCapiEvent: mocks.metaRetry,
  NO_EVENT_ACTIONS: {
    retry: { allowed: false, reason: "notMetaEvent" },
    resend: { allowed: false, reason: "notMetaEvent" },
  },
}))

const { describeGoogleEventActions, retryConversionEvent } = await import(
  "../src/conversions/retry-event"
)

const failedGoogle = { id: "5", workspaceId: "ws-1", status: "failed" }

beforeEach(() => {
  vi.resetAllMocks()
})

const erasedGoogle = { ...failedGoogle, source: "lead", clickId: "erased-lead" }

describe("a conversion of an erased lead", () => {
  test("is never retried from the Conversions screen, and the screen is not offered a Retry", async () => {
    mocks.googleFind.mockResolvedValue(erasedGoogle)

    await expect(
      retryConversionEvent({ workspaceId: "ws-1", id: "ga_5" }),
    ).rejects.toMatchObject({ data: { reason: "notFailed" } })
    expect(mocks.googleRetry).not.toHaveBeenCalled()
    await expect(
      describeGoogleEventActions({ workspaceId: "ws-1", id: "ga_5" }),
    ).resolves.toMatchObject({ retry: { allowed: false } })
  })
})

describe("retryConversionEvent", () => {
  test("a Meta id goes through the Meta retry unchanged", async () => {
    const result = { id: "mc_3", status: "pending", enqueued: true }
    mocks.metaRetry.mockResolvedValue(result)

    expect(
      await retryConversionEvent({ workspaceId: "ws-1", id: "mc_3" }),
    ).toBe(result)
    expect(mocks.metaRetry).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "mc_3",
    })
    expect(mocks.googleRetry).not.toHaveBeenCalled()
  })

  test("a failed Google conversion of this workspace is redriven once", async () => {
    mocks.googleFind.mockResolvedValue(failedGoogle)
    mocks.googleRetry.mockResolvedValue({ status: "retried" })

    expect(
      await retryConversionEvent({ workspaceId: "ws-1", id: "ga_5" }),
    ).toEqual({
      id: "ga_5",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })
    expect(mocks.googleFind).toHaveBeenCalledWith({
      id: "5",
      workspaceId: "ws-1",
    })
    expect(mocks.googleRetry).toHaveBeenCalledWith({
      id: "5",
      workspaceId: "ws-1",
    })
    expect(mocks.metaRetry).not.toHaveBeenCalled()
  })

  test.each([
    ["missing (or of another workspace)", null, "notFound"],
    ["not failed", { ...failedGoogle, status: "processed" }, "notFailed"],
  ])("a Google conversion that is %s is refused with its reason", async (_label, event, reason) => {
    mocks.googleFind.mockResolvedValue(event)

    await expect(
      retryConversionEvent({ workspaceId: "ws-1", id: "ga_5" }),
    ).rejects.toMatchObject({ data: { reason } })
    expect(mocks.googleRetry).not.toHaveBeenCalled()
  })

  test("a Google conversion another click moved first is alreadyRetrying", async () => {
    mocks.googleFind.mockResolvedValue(failedGoogle)
    mocks.googleRetry.mockResolvedValue({ status: "notRetryable" })

    await expect(
      retryConversionEvent({ workspaceId: "ws-1", id: "ga_5" }),
    ).rejects.toMatchObject({ data: { reason: "alreadyRetrying" } })
  })
})

describe("describeGoogleEventActions", () => {
  test("a failed conversion can be retried and never resent", async () => {
    mocks.googleFind.mockResolvedValue(failedGoogle)

    expect(
      await describeGoogleEventActions({ workspaceId: "ws-1", id: "ga_5" }),
    ).toEqual({
      retry: { allowed: true },
      resend: { allowed: false, reason: "notMetaEvent" },
    })
  })

  test("any other conversion has no Retry", async () => {
    mocks.googleFind.mockResolvedValue({ ...failedGoogle, status: "sent" })

    expect(
      (await describeGoogleEventActions({ workspaceId: "ws-1", id: "ga_5" }))
        .retry,
    ).toEqual({ allowed: false, reason: "notFailed" })
  })
})
