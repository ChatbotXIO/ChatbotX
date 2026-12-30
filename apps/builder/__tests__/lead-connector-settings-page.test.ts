// @vitest-environment node
import { isValidElement, type ReactElement, type ReactNode } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findPlatformPublicSpy,
  resolveForOwnerSpy,
  resolvePublicForUserSpy,
  findTenantSpy,
  findDomainSpy,
  isCloudSpy,
} = vi.hoisted(() => ({
  findPlatformPublicSpy: vi.fn(),
  resolveForOwnerSpy: vi.fn(),
  resolvePublicForUserSpy: vi.fn(),
  findTenantSpy: vi.fn(),
  findDomainSpy: vi.fn(),
  isCloudSpy: vi.fn(),
}))

vi.mock("@/env", () => ({
  isCloud: isCloudSpy,
  env: {},
}))
vi.mock("@/lib/oauth-broker", () => ({
  getBrokerOrigin: () => "https://broker.test",
}))
vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, any> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.metadata = () => chain
  chain.use = () => chain
  chain.action = (handler: unknown) => handler
  return { authActionClient: chain, actionClient: chain }
})
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: {
    findPlatformPublic: findPlatformPublicSpy,
    resolveForOwner: resolveForOwnerSpy,
    resolvePublicForUser: resolvePublicForUserSpy,
  },
  tenantService: { findByOwner: findTenantSpy },
  customDomainService: { findActiveByTenantId: findDomainSpy },
  instagramIntegrationService: {},
  hasPlatformStripeWebhook: async () => false,
  canUseOwnCredentials: async () => true,
  isSuperAdmin: async () => true,
}))
vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    leadConnector: { credentialType: "leadConnector" },
  },
}))

const { LEADCONNECTOR_SCOPES } = await import(
  "@chatbotx.io/integration-leadconnector/constants"
)
const { ManagePlatformCredentials } = await import(
  "@/features/platform-credentials/manage-platform-credentials"
)
const { LeadConnectorSettings } = await import(
  "@/features/platform-credentials/lead-connector/lead-connector-settings"
)
const { resolveOAuthCredential } = await import(
  "@/features/connections/lib/resolve-connect-credential"
)

type CardProps = Parameters<typeof LeadConnectorSettings>[0]

const findCard = (node: ReactNode): ReactElement<CardProps> | undefined => {
  if (Array.isArray(node)) {
    return node.map(findCard).find(Boolean)
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return
  }
  if (node.type === LeadConnectorSettings) {
    return node as unknown as ReactElement<CardProps>
  }
  return findCard(node.props.children)
}

const cardProps = async (
  input: Parameters<typeof ManagePlatformCredentials>[0],
) => {
  const card = findCard(await ManagePlatformCredentials(input))
  if (!card) {
    throw new Error("LeadConnector card not rendered")
  }
  return card.props
}

/** What the connect flow sends when the owner's credential is `userId`'s. */
const connectCallbackUrl = async (userId: string | null) => {
  resolveForOwnerSpy.mockResolvedValue({
    userId,
    config: { clientId: "app-1", clientSecret: "top-secret" },
  })
  const resolved = await resolveOAuthCredential({
    provider: "leadConnector",
    ownerId: "owner-1",
  })
  return resolved?.callbackUrl
}

describe("LeadConnector card on the platform credentials page", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isCloudSpy.mockReturnValue(true)
    findTenantSpy.mockResolvedValue({ id: "tenant-1", status: "active" })
    findDomainSpy.mockResolvedValue({ domain: "reseller.test" })
    resolvePublicForUserSpy.mockResolvedValue(undefined)
    findPlatformPublicSpy.mockResolvedValue(undefined)
  })

  test("shows a reseller's own client id and nothing secret", async () => {
    resolvePublicForUserSpy.mockImplementation(async ({ type }) =>
      type === "leadConnector"
        ? {
            credentialId: "cred-1",
            publicConfig: { clientId: "app-1" },
            isInherited: false,
          }
        : undefined,
    )

    const props = await cardProps({ userId: "owner-1" })

    expect(props.publicConfig).toEqual({ clientId: "app-1" })
    expect(props.isInherited).toBe(false)
    expect(JSON.stringify(props)).not.toContain("ecret")
    expect(resolveForOwnerSpy).not.toHaveBeenCalled()
    expect(props.returnUrl).toBe(
      "https://reseller.test/integrations/crm/callback",
    )
    expect(props.returnUrl).toBe(await connectCallbackUrl("owner-1"))
  })

  test("marks the platform default as inherited without exposing it", async () => {
    resolvePublicForUserSpy.mockResolvedValue({
      publicConfig: { clientId: "platform-app" },
      isInherited: true,
    })

    const props = await cardProps({ userId: "owner-1" })

    expect(props.isInherited).toBe(true)
    expect(props.publicConfig).toBeNull()
    // The address of the reseller's OWN app: what they register to override.
    expect(props.returnUrl).toBe(await connectCallbackUrl("owner-1"))
  })

  test("uses the broker address for the platform's keys", async () => {
    const props = await cardProps({ scope: "platform" })

    expect(props.returnUrl).toBe(
      "https://broker.test/integrations/crm/callback",
    )
    expect(props.returnUrl).toBe(await connectCallbackUrl(null))
  })

  test("uses the broker address when self-hosted", async () => {
    isCloudSpy.mockReturnValue(false)

    const props = await cardProps({ userId: "owner-1" })

    expect(props.returnUrl).toBe(await connectCallbackUrl(null))
  })

  test("passes the provider's own scope list", async () => {
    const props = await cardProps({ userId: "owner-1" })

    expect(props.scopes).toEqual(LEADCONNECTOR_SCOPES)
    expect(props.scopes).toHaveLength(7)
  })
})
