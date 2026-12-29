import { describe, expect, test, vi } from "vitest"
import {
  AuthType,
  apiKeyConnection,
  buildFacebookDialogUrl,
  checkReusableMetaToken,
  evaluateReusableMetaToken,
  googleOAuthConnection,
  googleTokensToAuth,
  isGoogleRevokedError,
  isUnauthorizedStatusError,
  oauth2Auth,
  probeVerify,
  SdkException,
  selfServeConnection,
  verifyGraphToken,
} from "../src"

describe("probeVerify", () => {
  test("maps provider failures to stable health results", async () => {
    const failure = new Error("credential rejected")

    await expect(
      probeVerify(() => Promise.reject(failure), {
        label: "fixture",
        isRevoked: (error) => error === failure,
      }),
    ).resolves.toEqual({
      ok: false,
      revoked: true,
      error: "credential rejected",
    })
  })
})

describe("isGoogleRevokedError", () => {
  test.each([
    [401, "Unauthorized"],
    [400, "invalid_grant"],
  ])("recognizes status %i with %s", (status, message) => {
    const error = Object.assign(new Error(message), { response: { status } })

    expect(isGoogleRevokedError(error)).toBe(true)
  })

  test("recognizes an original Google response wrapped by SdkException", () => {
    const originError = Object.assign(new Error("Unauthorized"), {
      response: { status: 401 },
    })
    const wrappedError = new SdkException(
      "Google Calendar API error: Unauthorized",
    ).setOriginError(originError)

    expect(isGoogleRevokedError(wrappedError)).toBe(true)
  })

  test("rejects transient and malformed errors", () => {
    const transientError = Object.assign(new Error("upstream failure"), {
      response: { status: 503 },
    })

    expect(isGoogleRevokedError(transientError)).toBe(false)
    expect(isGoogleRevokedError(new Error("invalid_grant"))).toBe(false)
  })
})

describe("apiKeyConnection", () => {
  test("builds auth, probes exactly once, and returns the built auth", async () => {
    const auth = { authType: AuthType.custom as const, apiKey: "key" }
    const buildAuth = vi.fn(async () => auth)
    const probe = vi.fn(async () => undefined)
    const connection = apiKeyConnection({
      integrationKey: "fixture",
      displayName: "Fixture",
      buildAuth,
      probe,
    })

    const result = await connection.fromCredentials?.({ apiKey: " key " })

    expect(buildAuth).toHaveBeenCalledWith({ apiKey: " key " })
    expect(probe).toHaveBeenCalledExactlyOnceWith(auth)
    expect(result).toBe(auth)
  })

  test("verify reports a revoked probe failure instead of throwing", async () => {
    const failure = new Error("invalid key")
    const connection = apiKeyConnection({
      integrationKey: "fixture",
      displayName: "Fixture",
      buildAuth: async () => ({ authType: AuthType.custom as const }),
      probe: () => Promise.reject(failure),
      isRevoked: (error) => error === failure,
    })

    await expect(
      connection.verify({ auth: { authType: AuthType.custom } }),
    ).resolves.toEqual({ ok: false, revoked: true, error: "invalid key" })
  })
})

describe("OAuth helpers", () => {
  test("oauth2Auth preserves provider settings and uses the exchange callback", () => {
    expect(
      oauth2Auth(
        {
          clientId: "client-1",
          clientSecret: "secret-1",
          verifyToken: "verify-1",
          version: "v23.0",
        },
        "https://app.test/callback",
        { accessToken: "access-1" },
      ),
    ).toEqual({
      authType: "oauth2",
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUrl: "https://app.test/callback",
      verifyToken: "verify-1",
      version: "v23.0",
      tokens: { accessToken: "access-1" },
    })
  })

  test("googleOAuthConnection passes state and maps exchanged tokens", async () => {
    const generateAuthUrl = vi.fn(() => "https://accounts.test/authorize")
    const getToken = vi.fn(async () => ({
      tokens: {
        access_token: "access-1",
        expiry_date: 1_700_000_000_000,
        refresh_token: "refresh-1",
        scope: "scope-1",
      },
    }))
    const getClient = vi.fn(() => ({ generateAuthUrl, getToken }))
    const connection = googleOAuthConnection({
      getClient,
      scopes: ["scope-1"],
    })
    const credential = {
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUrl: "https://legacy.test/callback",
    }

    expect(
      connection.authorizeUrl({
        credential,
        callbackUrl: "https://app.test/callback",
        state: "session-1.nonce-1",
      }),
    ).toBe("https://accounts.test/authorize")
    expect(generateAuthUrl).toHaveBeenCalledWith({
      access_type: "offline",
      prompt: "consent",
      scope: ["scope-1"],
      state: "session-1.nonce-1",
    })

    await expect(
      connection.exchangeCode({
        code: "code-1",
        callbackUrl: "https://app.test/callback",
        credential,
      }),
    ).resolves.toEqual({
      authType: "oauth2",
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUrl: "https://app.test/callback",
      tokens: {
        accessToken: "access-1",
        expiresAt: "2023-11-14T22:13:20.000Z",
        refreshToken: "refresh-1",
      },
      metadata: { scope: "scope-1" },
    })
  })

  test("googleTokensToAuth handles absent expiry without constructing an invalid date", () => {
    const auth = googleTokensToAuth(
      {
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUrl: "https://legacy.test/callback",
      },
      "https://app.test/callback",
      { access_token: "access-1", refresh_token: "refresh-1" },
    )

    expect(auth.tokens.expiresAt).toBeUndefined()
    expect(auth.redirectUrl).toBe("https://app.test/callback")
  })

  test("googleTokensToAuth rejects a callback response without a refresh token", () => {
    expect(() =>
      googleTokensToAuth(
        {
          clientId: "client-1",
          clientSecret: "secret-1",
          redirectUrl: "https://legacy.test/callback",
        },
        "https://app.test/callback",
        { access_token: "access-1" },
      ),
    ).toThrow("Google OAuth response has no refresh token")
  })
  test("googleTokensToAuth rejects a callback response without an access token", () => {
    expect(() =>
      googleTokensToAuth(
        {
          clientId: "client-1",
          clientSecret: "secret-1",
          redirectUrl: "https://legacy.test/callback",
        },
        "https://app.test/callback",
        { refresh_token: "refresh-1" },
      ),
    ).toThrow("Google OAuth response has no access token")
  })
})

describe("Meta helpers", () => {
  test("buildFacebookDialogUrl keeps state verbatim", () => {
    const url = new URL(
      buildFacebookDialogUrl({
        clientId: "client-1",
        callbackUrl: "https://app.test/callback",
        scopes: ["pages_show_list"],
        state: "session-1.nonce-1",
        version: "v23.0",
        authType: "rerequest",
      }),
    )

    expect(url.searchParams.get("state")).toBe("session-1.nonce-1")
    expect(url.searchParams.get("auth_type")).toBe("rerequest")
  })

  test("verifyGraphToken maps invalid debug results to revoked health", async () => {
    const debugToken = vi.fn(async () => ({ is_valid: false }))
    const verify = verifyGraphToken({ label: "Meta", debugToken })

    await expect(
      verify({
        auth: {
          clientId: "client-1",
          clientSecret: "secret-1",
          tokens: { accessToken: "access-1" },
          metadata: { version: "v23.0" },
        },
      }),
    ).resolves.toEqual({
      ok: false,
      revoked: true,
      error: "Meta access token is invalid",
    })
    expect(debugToken).toHaveBeenCalledWith({
      inputToken: "access-1",
      appAccessToken: "client-1|secret-1",
      version: "v23.0",
    })
  })

  describe("verifyGraphToken without an App Secret", () => {
    const noSecretAuth = {
      clientId: "client-1",
      clientSecret: "",
      noClientSecret: true as const,
      tokens: { accessToken: "page-token" },
      metadata: { version: "v23.0" },
    }

    test("probes with the token itself and never calls debug_token", async () => {
      const debugToken = vi.fn()
      const probeWithoutSecret = vi.fn(async () => ({ id: "me" }))
      const verify = verifyGraphToken({
        label: "Meta",
        debugToken,
        probeWithoutSecret,
      })

      await expect(verify({ auth: noSecretAuth })).resolves.toEqual({
        ok: true,
      })
      expect(probeWithoutSecret).toHaveBeenCalledWith({
        accessToken: "page-token",
        version: "v23.0",
      })
      expect(debugToken).not.toHaveBeenCalled()
    })

    test("a revoked token on the probe needs reauthorization", async () => {
      const revoked = new Error("revoked")
      const verify = verifyGraphToken({
        label: "Meta",
        debugToken: vi.fn(),
        isRevoked: (error) => error === revoked,
        probeWithoutSecret: vi.fn().mockRejectedValue(revoked),
      })

      await expect(verify({ auth: noSecretAuth })).resolves.toMatchObject({
        ok: false,
        revoked: true,
      })
    })

    test("a secret still goes through debug_token", async () => {
      const debugToken = vi.fn(async () => ({ is_valid: true }))
      const probeWithoutSecret = vi.fn()
      const verify = verifyGraphToken({
        label: "Meta",
        debugToken,
        probeWithoutSecret,
      })

      await verify({ auth: { ...noSecretAuth, clientSecret: "secret-1" } })

      expect(debugToken).toHaveBeenCalledTimes(1)
      expect(probeWithoutSecret).not.toHaveBeenCalled()
    })
    test("an empty secret without the marker still goes through debug_token", async () => {
      const debugToken = vi.fn(async () => ({ is_valid: true }))
      const probeWithoutSecret = vi.fn()
      const verify = verifyGraphToken({
        label: "Meta",
        debugToken,
        probeWithoutSecret,
      })

      await verify({ auth: { ...noSecretAuth, noClientSecret: undefined } })

      expect(debugToken).toHaveBeenCalled()
      expect(probeWithoutSecret).not.toHaveBeenCalled()
    })
  })
})

describe("selfServeConnection", () => {
  test("uses workspace identity and reports healthy", async () => {
    const connection = selfServeConnection({
      displayName: "Built-in",
      multiAccount: false,
    })

    expect(connection.describe({ authType: AuthType.none })).toEqual({
      sourceId: "workspace",
      displayName: "Built-in",
    })
    await expect(
      connection.verify({ auth: { authType: AuthType.none } }),
    ).resolves.toEqual({ ok: true })
  })
})

describe("isUnauthorizedStatusError", () => {
  test("matches only unauthorized status errors", () => {
    expect(isUnauthorizedStatusError({ statusCode: 401 })).toBe(true)
    expect(isUnauthorizedStatusError({ statusCode: 403 })).toBe(false)
    expect(isUnauthorizedStatusError({ statusCode: 500 })).toBe(false)
    expect(isUnauthorizedStatusError(new Error("boom"))).toBe(false)
  })
})

describe("evaluateReusableMetaToken", () => {
  const NOW_SECONDS = 1_800_000_000
  const requirements = {
    appId: "app-1",
    requiredScopes: ["pages_show_list", "pages_messaging"],
    nowSeconds: NOW_SECONDS,
  }
  const valid = {
    is_valid: true,
    app_id: "app-1",
    type: "USER",
    scopes: ["pages_show_list", "pages_messaging", "extra"],
    expires_at: NOW_SECONDS + 100,
    data_access_expires_at: NOW_SECONDS + 100,
  }

  test("accepts a valid token of the current app with every scope", () => {
    expect(evaluateReusableMetaToken(valid, requirements)).toBe("reusable")
  })

  test("treats an expiry of 0 as never expiring", () => {
    expect(
      evaluateReusableMetaToken(
        { ...valid, expires_at: 0, data_access_expires_at: 0 },
        requirements,
      ),
    ).toBe("reusable")
  })

  test.each([
    ["is_valid false", { is_valid: false }],
    ["is_valid missing", { is_valid: undefined }],
    ["another app", { app_id: "app-2" }],
    ["a page token", { type: "PAGE" }],
    ["a missing scope", { scopes: ["pages_show_list"] }],
    ["no scopes", { scopes: undefined }],
    ["an expired token", { expires_at: NOW_SECONDS }],
    ["expired data access", { data_access_expires_at: NOW_SECONDS - 1 }],
    ["no expires_at", { expires_at: undefined }],
    ["no data_access_expires_at", { data_access_expires_at: undefined }],
    [
      "neither expiry",
      { expires_at: undefined, data_access_expires_at: undefined },
    ],
  ])("rejects %s", (_name, override) => {
    expect(
      evaluateReusableMetaToken({ ...valid, ...override }, requirements),
    ).toBe("invalid")
  })
})

describe("checkReusableMetaToken", () => {
  const credential = {
    clientId: "app-1",
    clientSecret: "secret-1",
    version: "v23.0",
  }
  const requiredScopes = ["pages_show_list"]
  const FAR_FUTURE = Math.floor(Date.now() / 1000) + 3600
  const reusableData = {
    is_valid: true,
    app_id: "app-1",
    scopes: requiredScopes,
    expires_at: FAR_FUTURE,
    data_access_expires_at: FAR_FUTURE,
  }
  const failure = (status: number) =>
    new SdkException("failed", 400, 400).setOriginError(
      Object.assign(new Error("http"), { response: { status } }),
    )
  const check = (
    debugToken: () => Promise<unknown>,
    isTemporaryFailure = () => false,
  ) =>
    checkReusableMetaToken({
      accessToken: "token",
      credential,
      requiredScopes,
      debugToken: debugToken as never,
      isTemporaryFailure,
    })

  test("inspects the token with the app's own access token and judges the answer", async () => {
    const debugToken = vi.fn().mockResolvedValue(reusableData)

    await expect(check(debugToken)).resolves.toBe("reusable")
    expect(debugToken).toHaveBeenCalledTimes(1)
    expect(debugToken).toHaveBeenCalledWith({
      inputToken: "token",
      appAccessToken: "app-1|secret-1",
      version: "v23.0",
      retry: 0,
      signal: expect.any(AbortSignal),
    })
    await expect(
      check(() => Promise.resolve({ ...reusableData, is_valid: false })),
    ).resolves.toBe("invalid")
  })

  test("is unavailable, with no call, for an app without a secret", async () => {
    const debugToken = vi.fn()

    await expect(
      checkReusableMetaToken({
        accessToken: "token",
        credential: { ...credential, clientSecret: "" },
        requiredScopes,
        debugToken,
        isTemporaryFailure: () => false,
      }),
    ).resolves.toBe("unavailable")
    expect(debugToken).not.toHaveBeenCalled()
  })

  test.each([
    ["a failed fetch", new TypeError("fetch failed")],
    ["a timeout", new Error("timed out")],
    [
      "a wrapped transport failure",
      new SdkException("x", 400, 400).setOriginError(
        new TypeError("fetch failed"),
      ),
    ],
    ["a 408", failure(408)],
    ["a 429", failure(429)],
    ["a 503", failure(503)],
  ])("is unavailable on %s", async (_name, error) => {
    await expect(check(() => Promise.reject(error))).resolves.toBe(
      "unavailable",
    )
  })

  test("is unavailable when the integration calls the failure temporary", async () => {
    await expect(
      check(
        () => Promise.reject(failure(400)),
        () => true,
      ),
    ).resolves.toBe("unavailable")
  })

  test.each([
    400, 401,
  ])("is invalid when Meta answers with a %i", async (status) => {
    await expect(check(() => Promise.reject(failure(status)))).resolves.toBe(
      "invalid",
    )
  })
})
