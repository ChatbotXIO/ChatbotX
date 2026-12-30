import { AuthException, AuthType, SdkException } from "@chatbotx.io/sdk"
import { afterEach, describe, expect, test, vi } from "vitest"
import { integration } from "../src/integration"
import {
  CALLBACK_URL,
  CREDENTIAL,
  json,
  makeAuth,
  mockHttp,
  STARTED_AT,
  tokenBody,
} from "./helpers"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const provider = integration.connection
if (provider?.strategy !== "oauth_redirect") {
  throw new Error("expected an oauth_redirect provider")
}

const LOCATION = "GET /locations/loc1"

describe("leadConnector integration", () => {
  test("declares a single-account OAuth integration", () => {
    expect(integration.name).toBe("leadConnector")
    expect(provider).toMatchObject({
      kind: "integration",
      strategy: "oauth_redirect",
      multiAccount: false,
      autoConnectSingle: true,
      refreshBeforeVerify: true,
    })
  })

  test("builds the white-label authorize URL", () => {
    const url = new URL(
      provider.authorizeUrl({
        credential: CREDENTIAL,
        callbackUrl: CALLBACK_URL,
        state: "session.nonce+/=",
      }),
    )

    expect(url.origin + url.pathname).toBe(
      "https://marketplace.leadconnectorhq.com/v2/oauth/chooselocation",
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      redirect_uri: CALLBACK_URL,
      client_id: CREDENTIAL.clientId,
      scope:
        "contacts.readonly contacts.write opportunities.readonly opportunities.write oauth.readonly oauth.write locations.readonly",
      version_id: "app123",
      state: "session.nonce+/=",
    })
  })

  test("passes the sign-in start time to the exchange", async () => {
    // Only installs from the last minute count, so the clock must sit next to the fixture.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(STARTED_AT.getTime() + 1000)
    mockHttp({
      "POST /oauth/token": [
        () =>
          json(
            tokenBody("agency", { userType: "Company", companyId: "comp1" }),
          ),
      ],
      "GET /oauth/installed-locations": [
        () =>
          json({
            items: [{ _id: "loc1", installedAt: STARTED_AT.toISOString() }],
            pagination: { hasNextPage: false },
          }),
      ],
      "POST /oauth/location-token": [
        () => json(tokenBody("sub", { locationId: "loc1" }), 201),
      ],
      [LOCATION]: [() => json({ location: { name: "Main account" } })],
    })

    await expect(
      provider.exchangeCode({
        code: "code-1",
        callbackUrl: CALLBACK_URL,
        credential: CREDENTIAL,
        startedAt: STARTED_AT,
      }),
    ).resolves.toMatchObject({ metadata: { locationId: "loc1" } })
  })

  test("describes the sub-account, falling back to its id", () => {
    const auth = makeAuth()

    expect(provider.describe(auth)).toEqual({
      sourceId: "loc1",
      displayName: "loc1",
      authExpiresAt: auth.tokens.expiresAt,
    })
    expect(
      provider.describe({
        ...auth,
        metadata: { ...auth.metadata, locationName: "Main account" },
      }).displayName,
    ).toBe("Main account")
    expect(provider.candidateToConfig?.(auth)).toEqual({
      locationId: "loc1",
      companyId: "comp1",
      locationName: null,
    })
  })

  test("verify reads the sub-account", async () => {
    const http = mockHttp({ [LOCATION]: [() => json({ location: {} })] })
    const auth = makeAuth()

    await expect(provider.verify({ auth })).resolves.toEqual({
      ok: true,
      authExpiresAt: auth.tokens.expiresAt,
    })
    expect(http.paths()).toEqual([LOCATION])
  })

  test.each([
    [401, true],
    [403, false],
    [429, false],
    [500, false],
  ])("verify: %s means revoked=%s", async (status, revoked) => {
    mockHttp({ [LOCATION]: [() => json({ message: "Invalid JWT" }, status)] })

    await expect(provider.verify({ auth: makeAuth() })).resolves.toMatchObject({
      ok: false,
      revoked,
    })
  })

  test("only a dead token counts as revoked, not a rejected client", () => {
    expect(provider.isRevokedTokenError?.(new AuthException("dead"))).toBe(true)
    expect(
      provider.isRevokedTokenError?.(new SdkException("client", 401, 401)),
    ).toBe(false)
  })

  test("refreshAuth returns the rotated pair", async () => {
    mockHttp({ "POST /oauth/token": [() => json(tokenBody("new"))] })

    const auth = await integration.refreshAuth?.({ auth: makeAuth() })

    expect(auth).toMatchObject({
      authType: AuthType.oauth2,
      tokens: { accessToken: "new-access", refreshToken: "new-refresh" },
    })
  })

  test("disconnect makes no HighLevel call", async () => {
    const http = mockHttp({})

    await integration.disconnect(makeAuth())

    expect(http.calls).toHaveLength(0)
  })
})
