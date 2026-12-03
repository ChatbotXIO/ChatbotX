import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  exchangeCodeForToken: vi.fn(),
  exchangeUnifiedCodeForToken: vi.fn(),
  fetchInstagramAccount: vi.fn(),
  generateUnifiedAuthUrl: vi.fn(),
  getUnifiedInstagramAccounts: vi.fn(),
}))

vi.mock("../src/apis/auth", () => ({
  exchangeCodeForToken: mocks.exchangeCodeForToken,
  exchangeUnifiedCodeForToken: mocks.exchangeUnifiedCodeForToken,
  fetchInstagramAccount: mocks.fetchInstagramAccount,
  generateUnifiedAuthUrl: mocks.generateUnifiedAuthUrl,
  getUnifiedInstagramAccounts: mocks.getUnifiedInstagramAccounts,
}))

const { integration } = await import("../src/integration")

const credential = {
  clientId: "client-id",
  clientSecret: "client-secret",
  version: "v22.0",
}

const account = {
  id: "instagram-page-id",
  userId: "instagram-user-id",
  name: "Instagram Business",
  username: "instagram.business",
  accessToken: "long-lived-access-token",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.exchangeCodeForToken.mockResolvedValue({
    accessToken: "short-lived-access-token",
    grantedScopes: [
      "instagram_business_basic",
      "instagram_business_content_publish",
    ],
    userId: "token-exchange-user-id",
  })
  mocks.fetchInstagramAccount.mockResolvedValue(account)
})

describe("Instagram connection.authorizeUrl", () => {
  test("forces Instagram to ask for credentials instead of reusing a signed-in session", () => {
    const url = new URL(
      integration.connection.authorizeUrl?.({
        credential,
        callbackUrl: "https://app.example.test/connections/callback",
        state: "session-1.abc123",
      }) as string,
    )

    expect(url.origin + url.pathname).toBe(
      "https://www.instagram.com/oauth/authorize",
    )
    expect(url.searchParams.get("force_reauth")).toBe("true")
    expect(url.searchParams.get("state")).toBe("session-1.abc123")
  })
})

describe("Instagram connection identity", () => {
  test("stores and verifies the Instagram user id while preserving the legacy page id", async () => {
    const auth = await integration.connection.exchangeCode?.({
      code: "authorization-code",
      callbackUrl: "https://app.example.test/connections/callback",
      credential,
    })

    if (!auth) {
      throw new Error("Instagram connection has no exchangeCode")
    }

    const [candidate] =
      (await integration.connection.listCandidates?.({ auth })) ?? []
    expect(candidate?.auth).toMatchObject({
      metadata: {
        igId: "instagram-user-id",
        pageId: "instagram-page-id",
      },
    })

    if (!candidate) {
      throw new Error("Instagram connection has no candidate")
    }
    await expect(
      integration.connection.verify({ auth: candidate.auth }),
    ).resolves.toEqual({
      ok: true,
    })
  })

  test("carries the permissions of the code exchange in the stored auth metadata", async () => {
    const auth = await integration.connection.exchangeCode?.({
      code: "authorization-code",
      callbackUrl: "https://app.example.test/connections/callback",
      credential,
    })

    expect(auth).toMatchObject({
      metadata: {
        grantedScopes: [
          "instagram_business_basic",
          "instagram_business_content_publish",
        ],
      },
    })
  })

  test("stores null when the exchange reported no permissions", async () => {
    mocks.exchangeCodeForToken.mockResolvedValue({
      accessToken: "t",
      grantedScopes: null,
      userId: "u",
    })

    const auth = await integration.connection.exchangeCode?.({
      code: "c",
      callbackUrl: "https://app.example.test/connections/callback",
      credential,
    })

    expect(auth).toMatchObject({ metadata: { grantedScopes: null } })
  })
})
