import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lockIssuersForKeyShare: vi.fn(),
  lockMembershipForShare: vi.fn(),
  hasSupportAdminAccess: vi.fn(),
  consentRequired: vi.fn(async () => true),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectLinkBundleRepository: {
    lockIssuersForKeyShare: mocks.lockIssuersForKeyShare,
  },
  workspaceMemberRepository: {
    lockMembershipForShare: mocks.lockMembershipForShare,
  },
}))
vi.mock("../src/workspace-support-access/consent", () => ({
  isSupportConsentRequired: mocks.consentRequired,
}))
vi.mock("../src/workspace-support-access/resolve-access", () => ({
  hasSupportAdminAccess: mocks.hasSupportAdminAccess,
}))

const { lockLiveIssuer, requireLiveIssuer, resolveIssuerPolicy } = await import(
  "../src/connect-link/issuer-access"
)

const tx = { tag: "tx" } as never
const policy = { supportConsentRequired: true }
const person = {
  workspaceId: "ws-1",
  issuerUserId: "u-1",
  issuerTokenId: null,
  issuerCredentialId: "account:42",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.lockIssuersForKeyShare.mockResolvedValue(true)
  mocks.lockMembershipForShare.mockResolvedValue({
    role: "owner",
    permissions: {},
  })
  mocks.hasSupportAdminAccess.mockResolvedValue(false)
})

describe("lockLiveIssuer", () => {
  test("locks the user, token, account token and OAuth grant the credential names", async () => {
    await lockLiveIssuer(
      { ...person, issuerCredentialId: "oauth:client-1:u-1" },
      tx,
      policy,
    )

    expect(mocks.lockIssuersForKeyShare).toHaveBeenCalledWith(
      {
        issuerUserId: "u-1",
        issuerTokenId: null,
        issuerAccountTokenId: null,
        issuerOauthGrant: { clientId: "client-1", userId: "u-1" },
      },
      tx,
    )
    await lockLiveIssuer(person, tx, policy)
    expect(mocks.lockIssuersForKeyShare).toHaveBeenLastCalledWith(
      expect.objectContaining({ issuerAccountTokenId: "42" }),
      tx,
    )
  })

  test("is gone when an issuer row is gone, and never reads the membership", async () => {
    mocks.lockIssuersForKeyShare.mockResolvedValue(false)

    await expect(lockLiveIssuer(person, tx, policy)).resolves.toBe("gone")
    expect(mocks.lockMembershipForShare).not.toHaveBeenCalled()
  })

  test("a link that names no issuer at all is gone, and nothing is locked", async () => {
    await expect(
      lockLiveIssuer(
        {
          ...person,
          issuerUserId: null,
          issuerTokenId: null,
          issuerCredentialId: null,
        },
        tx,
        policy,
      ),
    ).resolves.toBe("gone")
    expect(mocks.lockIssuersForKeyShare).not.toHaveBeenCalled()
  })

  test("is live for a workspace token, which has no person to check", async () => {
    await expect(
      lockLiveIssuer(
        { ...person, issuerUserId: null, issuerTokenId: "7" },
        tx,
        policy,
      ),
    ).resolves.toBe("live")
    expect(mocks.lockMembershipForShare).not.toHaveBeenCalled()
  })

  test.each([
    ["an owner", { role: "owner", permissions: {} }, "live"],
    [
      "a super admin",
      { role: "agent", permissions: { superAdmin: true } },
      "live",
    ],
    ["an agent", { role: "agent", permissions: {} }, "notAdmin"],
    ["a removed member", undefined, "notAdmin"],
  ])("a person who is %s is %s", async (_name, member, expected) => {
    mocks.lockMembershipForShare.mockResolvedValue(member)

    await expect(lockLiveIssuer(person, tx, policy)).resolves.toBe(expected)
  })

  test("a person with no membership row is live only through a support session, read on the same transaction", async () => {
    mocks.lockMembershipForShare.mockResolvedValue(undefined)
    mocks.hasSupportAdminAccess.mockResolvedValue(true)

    await expect(lockLiveIssuer(person, tx, policy)).resolves.toBe("live")
    expect(mocks.hasSupportAdminAccess).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "u-1",
      tx,
      supportConsentRequired: true,
    })
  })
})

describe("requireLiveIssuer", () => {
  test("a gone credential is the 401 a client must drop", async () => {
    mocks.lockIssuersForKeyShare.mockResolvedValue(false)

    await expect(requireLiveIssuer(person, tx, policy)).rejects.toMatchObject({
      code: "INVALID_CHATBOT_TOKEN",
      httpStatusCode: 401,
    })
  })

  test("a valid credential of a person who is no longer an admin is a 403, not a 401", async () => {
    mocks.lockMembershipForShare.mockResolvedValue({
      role: "agent",
      permissions: {},
    })

    await expect(requireLiveIssuer(person, tx, policy)).rejects.toMatchObject({
      code: "connectLinkIssuerNotAdmin",
      httpStatusCode: 403,
    })
  })

  test("a live issuer passes", async () => {
    await expect(requireLiveIssuer(person, tx, policy)).resolves.toBeUndefined()
  })
})

describe("resolveIssuerPolicy", () => {
  test.each([
    true,
    false,
  ])("reads whether support consent is required (%s) outside any transaction", async (required) => {
    mocks.consentRequired.mockResolvedValue(required)

    await expect(resolveIssuerPolicy()).resolves.toEqual({
      supportConsentRequired: required,
    })
  })
})
