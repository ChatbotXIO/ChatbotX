// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isCloud: vi.fn(),
  findOwnerAppSummary: vi.fn(),
  saveOwnerApp: vi.fn(),
  resolveTenantProviderOrigin: vi.fn(),
  resolveCredentialOwnerIdForWorkspace: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@/env", () => ({ isCloud: mocks.isCloud }))
vi.mock("@chatbotx.io/business", () => ({
  resolveCredentialOwnerIdForWorkspace:
    mocks.resolveCredentialOwnerIdForWorkspace,
  platformCredentialService: {
    findOwnerAppSummary: mocks.findOwnerAppSummary,
    saveOwnerApp: mocks.saveOwnerApp,
  },
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  DEFAULT_API_VERSION: "v23.0",
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/provider-origin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/provider-origin")>(
    "@/lib/provider-origin",
  )
  return {
    ...actual,
    resolveTenantProviderOrigin: mocks.resolveTenantProviderOrigin,
  }
})

const { getOwnMetaApp, saveOwnMetaApp } = await import(
  "@/features/integration-messenger/lib/own-meta-app"
)

const workspace = { id: "ws-1", ownerId: "owner-1", tenantId: "tenant-1" }
const owner = { workspace, userId: "owner-1" }
const member = { workspace, userId: "member-1" }

const summary = {
  credentialId: "cred-9",
  appId: "123456789",
  verifyToken: "verify-abc",
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isCloud.mockReturnValue(true)
  mocks.findOwnerAppSummary.mockResolvedValue(summary)
  mocks.saveOwnerApp.mockResolvedValue({ id: "cred-9" })
  mocks.resolveCredentialOwnerIdForWorkspace.mockResolvedValue("owner-1")
  mocks.resolveTenantProviderOrigin.mockResolvedValue("https://app.example.com")
})

describe("the account owner's own Meta app", () => {
  test("returns the app id, the credential-scoped webhook URL, and the verify token", async () => {
    const { app } = await getOwnMetaApp(owner)

    expect(app).toEqual({
      appId: "123456789",
      verifyToken: "verify-abc",
      webhookUrl:
        "https://app.example.com/integrations/messenger/webhook/c/cred-9",
    })
    expect(JSON.stringify(app)).not.toContain("ecret")
  })

  test("a white-label customer sees the webhook on their reseller's domain", async () => {
    mocks.resolveCredentialOwnerIdForWorkspace.mockResolvedValue("reseller-1")
    mocks.resolveTenantProviderOrigin.mockResolvedValue(
      "https://bot.reseller.test",
    )

    const { app } = await getOwnMetaApp(owner)

    expect(mocks.resolveCredentialOwnerIdForWorkspace).toHaveBeenCalledWith(
      "ws-1",
      workspace,
    )
    expect(mocks.resolveTenantProviderOrigin).toHaveBeenCalledWith("reseller-1")
    expect(app?.webhookUrl).toBe(
      "https://bot.reseller.test/integrations/messenger/webhook/c/cred-9",
    )
  })

  test("is null while nothing is saved", async () => {
    mocks.findOwnerAppSummary.mockResolvedValue(undefined)

    expect(await getOwnMetaApp(owner)).toEqual({ app: null })
  })

  test("adds the app by its id alone under the workspace owner's id with the platform's default Graph version", async () => {
    const saved = await saveOwnMetaApp({ workspace, appId: "123456789" })

    expect(mocks.saveOwnerApp).toHaveBeenCalledWith({
      ownerId: "owner-1",
      credentialOwnerId: "owner-1",
      credentialType: "messenger",
      appId: "123456789",
      defaultVersion: "v23.0",
    })
    expect(saved).toBe(true)
  })

  test("an app ChatbotX already holds is not saved", async () => {
    mocks.saveOwnerApp.mockResolvedValue(null)

    expect(await saveOwnMetaApp({ workspace, appId: "123456789" })).toBe(false)
  })

  test("reads as no app, not as an error, for another member of the workspace", async () => {
    expect(await getOwnMetaApp(member)).toEqual({ app: null })
    expect(mocks.findOwnerAppSummary).not.toHaveBeenCalled()
  })

  test("reads as no app, not as an error, on a self-hosted install", async () => {
    mocks.isCloud.mockReturnValue(false)

    expect(await getOwnMetaApp(owner)).toEqual({ app: null })
    expect(mocks.findOwnerAppSummary).not.toHaveBeenCalled()
  })
})
