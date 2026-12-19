// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockListByContact = vi.fn()
const mockFindByUncached = vi.fn()
const mockListNumbers = vi.fn()
const mockContactFind = vi.fn()
const mockWorkspaceFind = vi.fn()
const mockInboxFindMany = vi.fn()

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      contactModel: { findFirst: mockContactFind },
      workspaceModel: { findFirst: mockWorkspaceFind },
      inboxModel: { findMany: mockInboxFindMany },
    },
  },
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    listByContactIdUncached: mockListByContact,
    findByUncached: mockFindByUncached,
  },
}))

vi.mock("../src/integration-sms/service", () => ({
  integrationSmsService: { listByWorkspace: mockListNumbers },
}))

const { resolveSmsDeliveryTarget } = await import(
  "../src/integration-sms/delivery-inbox"
)

const input = { workspaceId: "ws-1", contactId: "contact-1" }

describe("resolveSmsDeliveryTarget", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListByContact.mockResolvedValue([
      { id: "ci-messenger", channel: "messenger", lastIncomingMessageAt: null },
    ])
    mockContactFind.mockResolvedValue({ phoneNumber: "+18777804236" })
    mockWorkspaceFind.mockResolvedValue({ targetCountry: "unknown" })
    mockListNumbers.mockResolvedValue([{ inboxId: "inbox-sms" }])
    mockInboxFindMany.mockResolvedValue([{ id: "inbox-sms" }])
  })

  test("uses the contact's own SMS contact inbox", async () => {
    mockListByContact.mockResolvedValue([
      { id: "ci-messenger", channel: "messenger", lastIncomingMessageAt: null },
      {
        id: "ci-sms",
        inboxId: "inbox-sms",
        channel: "sms",
        lastIncomingMessageAt: null,
      },
    ])
    mockFindByUncached.mockResolvedValue({ id: "ci-sms", channel: "sms" })

    expect(await resolveSmsDeliveryTarget(input)).toEqual({
      kind: "contactInbox",
      contactInbox: { id: "ci-sms", channel: "sms" },
    })
  })

  test("skips an SMS contact inbox whose number was disconnected and texts from a connected one", async () => {
    mockListByContact.mockResolvedValue([
      {
        id: "ci-old",
        inboxId: "inbox-gone",
        channel: "sms",
        lastIncomingMessageAt: new Date("2026-12-01"),
      },
    ])

    expect(await resolveSmsDeliveryTarget(input)).toEqual({
      kind: "direct",
      inboxId: "inbox-sms",
      to: "+18777804236",
    })
    expect(mockFindByUncached).not.toHaveBeenCalled()
  })

  test("prefers a connected SMS contact inbox over a more recent disconnected one", async () => {
    mockListByContact.mockResolvedValue([
      {
        id: "ci-old",
        inboxId: "inbox-gone",
        channel: "sms",
        lastIncomingMessageAt: new Date("2026-12-10"),
      },
      {
        id: "ci-sms",
        inboxId: "inbox-sms",
        channel: "sms",
        lastIncomingMessageAt: new Date("2026-12-01"),
      },
    ])
    mockFindByUncached.mockResolvedValue({ id: "ci-sms", channel: "sms" })

    expect(await resolveSmsDeliveryTarget(input)).toMatchObject({
      kind: "contactInbox",
      contactInbox: { id: "ci-sms" },
    })
    expect(mockFindByUncached).toHaveBeenCalledWith({
      where: { id: "ci-sms", contactId: "contact-1" },
    })
  })

  test("texts the phone directly when the contact has no SMS contact inbox", async () => {
    expect(await resolveSmsDeliveryTarget(input)).toEqual({
      kind: "direct",
      inboxId: "inbox-sms",
      to: "+18777804236",
    })
  })

  test("skips SMS numbers whose inbox is not connected", async () => {
    mockListNumbers.mockResolvedValue([
      { inboxId: "inbox-gone" },
      { inboxId: "inbox-sms" },
    ])

    expect(await resolveSmsDeliveryTarget(input)).toMatchObject({
      inboxId: "inbox-sms",
    })
  })

  test("returns nothing without a phone number", async () => {
    mockContactFind.mockResolvedValue({ phoneNumber: null })

    expect(await resolveSmsDeliveryTarget(input)).toBeUndefined()
  })

  test("returns nothing for a phone that does not parse", async () => {
    mockContactFind.mockResolvedValue({ phoneNumber: "12" })

    expect(await resolveSmsDeliveryTarget(input)).toBeUndefined()
  })

  test("returns nothing without a connected SMS number", async () => {
    mockInboxFindMany.mockResolvedValue([])

    expect(await resolveSmsDeliveryTarget(input)).toBeUndefined()
  })
})
