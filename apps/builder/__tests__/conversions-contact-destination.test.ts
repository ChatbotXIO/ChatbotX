// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  contactIdFor: vi.fn(),
  findByContactWithInboxes: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findByContactWithInboxes: mocks.findByContactWithInboxes,
    resolveContactInboxForConversation: vi.fn(),
  },
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  contactIdFor: mocks.contactIdFor,
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { NotFoundWithReason, resolveContactDestination } = await import(
  "@/features/conversions/lib/contact-destination"
)

const context = { workspace: { id: "1" } }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.contactIdFor.mockResolvedValue("9")
})

describe("resolveContactDestination's 404s", () => {
  test("a customer who never chatted is the plain 404 the public route always returned, with the reason off `data`", async () => {
    mocks.findByContactWithInboxes.mockResolvedValue(undefined)

    const error = await resolveContactDestination(context, "id:9").catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(NotFoundWithReason)
    expect(error).toMatchObject({
      code: "notFound",
      httpStatusCode: 404,
      message: "Conversation not found",
      reason: "noConversation",
    })
    expect(error instanceof ChatbotXException ? error.data : "no").toBe(
      undefined,
    )
  })

  test("a customer who is not there keeps the message of the lookup and names the contact", async () => {
    mocks.contactIdFor.mockRejectedValue(
      new ChatbotXException("Contact not found", "notFound", 404),
    )

    const error = await resolveContactDestination(context, "id:9").catch(
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({
      message: "Contact not found",
      reason: "contactNotFound",
    })
    expect(error instanceof ChatbotXException ? error.data : "no").toBe(
      undefined,
    )
  })
})
