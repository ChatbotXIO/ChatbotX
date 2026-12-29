import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findRecentByContactIdFresh: vi.fn(),
  resolveContactVariablesDeep: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: {
    findRecentByContactIdFresh: mocks.findRecentByContactIdFresh,
  },
}))
vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: mocks.resolveContactVariablesDeep,
}))

const { resolveLeadConsentTemplates } = await import(
  "../src/integration/handlers/google-ads/resolve-lead-consent-templates"
)

const input = {
  workspaceId: "ws-1",
  contactId: "c-1",
  templates: { adUserData: "{{ads_consent}}" },
}

describe("resolveLeadConsentTemplates", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test("reads the templates against the contact's conversation with the latest message", async () => {
    mocks.findRecentByContactIdFresh.mockResolvedValue({ id: "ci-2" })
    mocks.resolveContactVariablesDeep.mockResolvedValue({
      adUserData: "granted",
    })

    await expect(resolveLeadConsentTemplates(input)).resolves.toEqual({
      adUserData: "granted",
    })
    expect(mocks.findRecentByContactIdFresh).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "c-1",
    })
    expect(mocks.resolveContactVariablesDeep).toHaveBeenCalledWith(
      "c-1",
      input.templates,
      { contactInbox: "ci-2" },
    )
  })

  test("a contact with no conversation cannot be read, so nothing is resolved", async () => {
    mocks.findRecentByContactIdFresh.mockResolvedValue(undefined)

    await expect(resolveLeadConsentTemplates(input)).resolves.toBeNull()
    expect(mocks.resolveContactVariablesDeep).not.toHaveBeenCalled()
  })
})
