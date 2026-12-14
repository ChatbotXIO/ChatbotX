import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByWorkspaceId: vi.fn(),
  updateSettings: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  googleAdsSettingsRepository: {
    findByWorkspaceId: mocks.findByWorkspaceId,
    updateSettings: mocks.updateSettings,
  },
}))

const { googleAdsSettingsService } = await import(
  "../src/google-ads-settings/service"
)

const WORKSPACE_ID = "ws-1"
const CONSENT = {
  adUserData: { type: "granted" },
  adPersonalization: { type: "variable", template: "{{contact.consent}}" },
} as const

const rowWith = (settings: unknown) => ({
  id: "gas-1",
  workspaceId: WORKSPACE_ID,
  settings,
})

describe("googleAdsSettingsService.getConsent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("returns absent with not-provided consent when there is no row", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(null)

    const result = await googleAdsSettingsService.getConsent(WORKSPACE_ID)

    expect(result).toEqual({
      status: "absent",
      consent: {
        adUserData: { type: "notProvided" },
        adPersonalization: { type: "notProvided" },
      },
    })
  })

  test("returns the stored consent of a valid v1 document", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(
      rowWith({ version: 1, consent: CONSENT }),
    )

    const result = await googleAdsSettingsService.getConsent(WORKSPACE_ID)

    expect(result).toEqual({ status: "ok", consent: CONSENT })
  })

  test("returns invalid when the stored document fails the schema", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(
      rowWith({ version: 1, consent: { adUserData: { type: "bogus" } } }),
    )

    expect(await googleAdsSettingsService.getConsent(WORKSPACE_ID)).toEqual({
      status: "invalid",
    })
  })

  test("returns invalid for an unknown version", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(
      rowWith({ version: 2, consent: CONSENT }),
    )

    expect(await googleAdsSettingsService.getConsent(WORKSPACE_ID)).toEqual({
      status: "invalid",
    })
  })

  test("reads only the requested workspace", async () => {
    mocks.findByWorkspaceId.mockResolvedValue(null)

    await googleAdsSettingsService.getConsent("ws-other")

    expect(mocks.findByWorkspaceId).toHaveBeenCalledTimes(1)
    expect(mocks.findByWorkspaceId).toHaveBeenCalledWith("ws-other")
  })
})

describe("googleAdsSettingsService.updateConsent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("writes the consent wrapped in a v1 document for the workspace", async () => {
    mocks.updateSettings.mockResolvedValue(rowWith({}))

    await googleAdsSettingsService.updateConsent(WORKSPACE_ID, CONSENT)

    expect(mocks.updateSettings).toHaveBeenCalledTimes(1)
    const [workspaceId, change] = mocks.updateSettings.mock.calls[0] ?? []
    expect(workspaceId).toBe(WORKSPACE_ID)
    expect(change(null)).toEqual({ version: 1, consent: CONSENT })
  })

  test("keeps the order setting read inside the lock, not one read before it", async () => {
    const orderPurchase = { enabled: true, conversionActionId: "123" }
    await googleAdsSettingsService.updateConsent(WORKSPACE_ID, CONSENT)
    const [, change] = mocks.updateSettings.mock.calls[0] ?? []
    expect(mocks.findByWorkspaceId).not.toHaveBeenCalled()
    expect(
      change(
        rowWith({
          version: 1,
          consent: {
            adUserData: { type: "notProvided" },
            adPersonalization: { type: "notProvided" },
          },
          orderPurchase,
        }),
      ),
    ).toEqual({ version: 1, consent: CONSENT, orderPurchase })
  })

  test("refuses an invalid payload without writing", async () => {
    await expect(
      googleAdsSettingsService.updateConsent(WORKSPACE_ID, {
        adUserData: { type: "bogus" },
        adPersonalization: { type: "granted" },
      } as never),
    ).rejects.toMatchObject({ httpStatusCode: 422, field: "adUserData.type" })

    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  test("refuses a variable template without a placeholder", async () => {
    await expect(
      googleAdsSettingsService.updateConsent(WORKSPACE_ID, {
        adUserData: { type: "variable", template: "granted" },
        adPersonalization: { type: "granted" },
      }),
    ).rejects.toThrow("googleAds.consent.validation.templateRequired")

    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })
})

describe("googleAdsSettingsService.updateOrderPurchase", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("keeps the consent read inside the lock", async () => {
    const orderPurchase = { enabled: true, conversionActionId: "123" }
    await googleAdsSettingsService.updateOrderPurchase(
      WORKSPACE_ID,
      orderPurchase,
    )
    const [workspaceId, change] = mocks.updateSettings.mock.calls[0] ?? []
    expect(workspaceId).toBe(WORKSPACE_ID)
    expect(change(rowWith({ version: 1, consent: CONSENT }))).toEqual({
      version: 1,
      consent: CONSENT,
      orderPurchase,
    })
    expect(change(null).consent).toEqual({
      adUserData: { type: "notProvided" },
      adPersonalization: { type: "notProvided" },
    })
  })
})
