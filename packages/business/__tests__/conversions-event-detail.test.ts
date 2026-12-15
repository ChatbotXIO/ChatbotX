import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listResendIds: vi.fn(),
  describeActions: vi.fn(),
  findByContact: vi.fn(),
  describeGoogle: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: { listResendIds: mocks.listResendIds },
}))
vi.mock("../src/meta-conversions/retry", () => ({
  describeMetaEventActions: mocks.describeActions,
  NO_EVENT_ACTIONS: {
    retry: { allowed: false, reason: "notMetaEvent" },
    resend: { allowed: false, reason: "notMetaEvent" },
  },
}))
vi.mock("../src/conversions/retry-event", () => ({
  describeGoogleEventActions: mocks.describeGoogle,
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findByContactWithInboxes: mocks.findByContact },
}))

const { toConversionEventDetail } = await import(
  "../src/conversions/event-detail"
)

const item = (overrides: object = {}) =>
  ({
    id: "mc_41",
    customer: { contactId: "9", name: "Lan", matchedAs: "chat" },
    failure: null,
    ...overrides,
  }) as never
const record = (overrides: object = {}) =>
  ({
    id: "mc_41",
    products: null,
    errorCode: null,
    importRow: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  }) as never

const OPEN = { retry: { allowed: true }, resend: { allowed: true } }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listResendIds.mockResolvedValue([])
  mocks.describeActions.mockResolvedValue(OPEN)
  mocks.findByContact.mockResolvedValue({ id: "c-5" })
})

describe("the detail of an event", () => {
  test("adds what only its own page needs to the list item, and keeps every field of the item", async () => {
    mocks.listResendIds.mockResolvedValue(["90", "80"])

    const detail = await toConversionEventDetail(
      "ws-1",
      item(),
      record({
        products: [{ id: "SKU-1", quantity: 2, itemPrice: 50 }],
        importRow: 12,
      }),
    )

    expect(detail).toMatchObject({
      id: "mc_41",
      customer: { contactId: "9" },
      products: [{ id: "SKU-1", quantity: 2, itemPrice: 50 }],
      errorCode: null,
      importRow: 12,
      conversationId: "c-5",
      resentAs: ["mc_90", "mc_80"],
      actions: OPEN,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    })
  })

  test("a failed event carries its stable failure code, never the provider's stored text", async () => {
    const detail = await toConversionEventDetail(
      "ws-1",
      item({
        failure: {
          code: "deliveryFailed",
          message: "The platform did not accept the event.",
        },
      }),
      record({ errorCode: "(#100) Invalid parameter for user a@b.co" }),
    )

    expect(detail.errorCode).toBe("deliveryFailed")
    expect(JSON.stringify(detail)).not.toContain("Invalid parameter")
  })

  test("an event with no order lines has an empty list, not null", async () => {
    expect(
      (await toConversionEventDetail("ws-1", item(), record())).products,
    ).toEqual([])
  })

  test("the copies and the actions are read for this workspace and this event only", async () => {
    await toConversionEventDetail("ws-1", item(), record())

    expect(mocks.listResendIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "41",
      limit: 20,
    })
    expect(mocks.describeActions).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "41",
    })
    expect(mocks.findByContact).toHaveBeenCalledWith({
      contactId: "9",
      workspaceId: "ws-1",
      includeReviews: true,
    })
  })

  test.each([
    ["an Auto send", "ac_5"],
    ["a TikTok", "tt_5"],
  ])("%s event has no copies and neither action, and reads no resend or action store", async (_label, id) => {
    const detail = await toConversionEventDetail(
      "ws-1",
      item({ id }),
      record({ id }),
    )

    expect(detail.resentAs).toEqual([])
    expect(detail.actions).toEqual({
      retry: { allowed: false, reason: "notMetaEvent" },
      resend: { allowed: false, reason: "notMetaEvent" },
    })
    expect(mocks.listResendIds).not.toHaveBeenCalled()
    expect(mocks.describeActions).not.toHaveBeenCalled()
    expect(mocks.describeGoogle).not.toHaveBeenCalled()
  })

  test("a Google Ads event takes its actions from Google's own rules, and has no copies", async () => {
    const googleActions = {
      retry: { allowed: true },
      resend: { allowed: false, reason: "notMetaEvent" },
    }
    mocks.describeGoogle.mockResolvedValue(googleActions)

    const detail = await toConversionEventDetail(
      "ws-1",
      item({ id: "ga_5" }),
      record({ id: "ga_5" }),
    )

    expect(detail.actions).toEqual(googleActions)
    expect(detail.resentAs).toEqual([])
    expect(mocks.describeGoogle).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "ga_5",
    })
    expect(mocks.describeActions).not.toHaveBeenCalled()
  })

  test("a customer with no contact, or who never chatted, has no conversation to open", async () => {
    const noContact = await toConversionEventDetail(
      "ws-1",
      item({ customer: { contactId: null, name: null, matchedAs: "inStore" } }),
      record(),
    )
    expect(noContact.conversationId).toBeNull()
    expect(mocks.findByContact).not.toHaveBeenCalled()

    mocks.findByContact.mockResolvedValue(undefined)
    expect(
      (await toConversionEventDetail("ws-1", item(), record())).conversationId,
    ).toBeNull()
  })
})
