// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const createAuth = vi.hoisted(() =>
  vi.fn((config: { publicOrigin?: string }) => ({ config })),
)
const resolveTenantByDomain = vi.hoisted(() =>
  vi.fn(async (_domain: string) => "42"),
)

vi.mock("@chatbotx.io/auth/server", () => ({ createAuth }))
vi.mock("@chatbotx.io/auth/tenant", () => ({
  resolveTenantByDomain,
  resolveTenantOwnerId: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  customDomainService: {},
  platformCredentialService: {},
}))
vi.mock("@chatbotx.io/database/schema", () => ({ ROOT_TENANT_ID: "1" }))
vi.mock("@/env", () => ({ isCommunity: false }))
vi.mock("@/lib/oauth-broker", () => ({ getBrokerOrigin: vi.fn() }))
vi.mock("@/lib/auth/on-user-created", () => ({ onUserCreated: vi.fn() }))
vi.mock("@/lib/auth/upgrade-facebook-account", () => ({
  FACEBOOK_SSO_SCOPES: [],
  upgradeFacebookAccount: vi.fn(),
}))

const load = async () => {
  vi.resetModules()
  return await import("@/lib/auth/auth-instances")
}

describe("getMcpAuthForHost", () => {
  beforeEach(() => {
    createAuth.mockClear()
    resolveTenantByDomain.mockClear()
    resolveTenantByDomain.mockResolvedValue("42")
  })

  test("builds one instance per custom domain, keyed by hostname", async () => {
    const { getMcpAuthForHost } = await load()

    const first = await getMcpAuthForHost("https://Chat.Acme.com")
    const second = await getMcpAuthForHost("https://chat.acme.com")

    expect(first).not.toBeNull()
    expect(second).toBe(first)
    expect(createAuth).toHaveBeenCalledTimes(1)
    expect(createAuth).toHaveBeenCalledWith(
      expect.objectContaining({ publicOrigin: "https://chat.acme.com" }),
    )
  })

  test.each([
    ["https://chat.acme.com:1"],
    ["https://chat.acme.com:8443"],
    ["http://chat.acme.com"],
  ])("ignores %s without a tenant lookup or a new instance", async (origin) => {
    const { getMcpAuthForHost } = await load()

    await expect(getMcpAuthForHost(origin, "42")).resolves.toBeNull()
    expect(resolveTenantByDomain).not.toHaveBeenCalled()
    expect(createAuth).not.toHaveBeenCalled()
  })

  test("returns null on the platform host and evicts a disabled domain", async () => {
    const { getMcpAuthForHost } = await load()

    const active = await getMcpAuthForHost("https://chat.acme.com")
    resolveTenantByDomain.mockResolvedValue("1")
    await expect(getMcpAuthForHost("https://chat.acme.com")).resolves.toBeNull()
    resolveTenantByDomain.mockResolvedValue("42")
    const rebuilt = await getMcpAuthForHost("https://chat.acme.com")

    expect(rebuilt).not.toBe(active)
    expect(createAuth).toHaveBeenCalledTimes(2)
  })
})
