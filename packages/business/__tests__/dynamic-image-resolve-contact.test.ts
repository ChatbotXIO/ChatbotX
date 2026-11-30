import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findRecentByContactId: vi.fn(),
  findLatestBySourceId: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  ilike: vi.fn(),
  db: {},
}))
vi.mock("@chatbotx.io/filesystem", () => ({ uploader: {} }))
vi.mock("../src/contact-custom-field/service", () => ({
  contactCustomFieldService: { findValue: vi.fn() },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    findRecentByContactId: mocks.findRecentByContactId,
    findLatestBySourceId: mocks.findLatestBySourceId,
  },
}))
vi.mock("../src/net/ssrf-guard", () => ({ isSsrfUnsafeUrl: vi.fn() }))
vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: vi.fn(),
  resolveWorkspaceAppUrl: vi.fn(),
}))
vi.mock("../src/dynamic-image/render", () => ({
  renderDynamicLayer: vi.fn(),
  renderStaticLayer: vi.fn(),
}))

const { dynamicImageService } = await import("../src/dynamic-image/service")

const resolve = (userId: string) =>
  dynamicImageService.resolveContactInbox({ workspaceId: "ws-1", userId })

describe("dynamicImageService.resolveContactInbox", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findRecentByContactId.mockResolvedValue(undefined)
    mocks.findLatestBySourceId.mockResolvedValue(undefined)
  })

  test("finds the contact by its own id, which flows put in {{user_id}}", async () => {
    const contactInbox = { id: "ci-1", contactId: "123" }
    mocks.findRecentByContactId.mockResolvedValue(contactInbox)

    expect(await resolve("123")).toBe(contactInbox)
    expect(mocks.findRecentByContactId).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "123",
    })
    expect(mocks.findLatestBySourceId).not.toHaveBeenCalled()
  })

  test("falls back to the channel-side id used by older links", async () => {
    const contactInbox = { id: "ci-2", contactId: "456" }
    mocks.findLatestBySourceId.mockResolvedValue(contactInbox)

    expect(await resolve("6543210987654321")).toBe(contactInbox)
    expect(mocks.findLatestBySourceId).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: "6543210987654321",
    })
  })

  test.each([
    ["a non-numeric id", "U4f9a0c"],
    ["an id past the bigint range", "9999999999999999999"],
  ])("does not look up %s as a contact id", async (_label, userId) => {
    await resolve(userId)

    expect(mocks.findRecentByContactId).not.toHaveBeenCalled()
    expect(mocks.findLatestBySourceId).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: userId,
    })
  })

  test("returns undefined when neither id matches", async () => {
    expect(await resolve("123")).toBeUndefined()
  })
})
