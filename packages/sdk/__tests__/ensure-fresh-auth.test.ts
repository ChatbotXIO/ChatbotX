import { describe, expect, test, vi } from "vitest"
import {
  AuthException,
  AuthRefreshException,
  AuthType,
  type AuthValue,
  type Context,
  Integration,
  type IntegrationDefinition,
  isTerminalAuthFailure,
  type Oauth2AuthValue,
  SdkException,
} from "../src"
import { sdkLogger } from "../src/lib/logger"

const baseAuth = (expiresAt: string): Oauth2AuthValue => ({
  authType: AuthType.oauth2,
  clientId: "client-1",
  clientSecret: "secret-1",
  redirectUrl: "https://example.com/callback",
  tokens: { accessToken: "token-1", expiresAt },
})

type RefreshAuthFn = (props: {
  auth: Oauth2AuthValue
}) => Promise<Oauth2AuthValue>

const makeIntegration = (
  refreshAuth: RefreshAuthFn,
  isRevokedTokenError?: (error: unknown) => boolean,
) =>
  new Integration<
    IntegrationDefinition<Record<string, never>, Oauth2AuthValue>
  >({
    name: "fixture",
    actions: {},
    handleRequest: async () => "ok",
    disconnect: async () => undefined,
    refreshAuth,
    connection: isRevokedTokenError
      ? {
          kind: "integration",
          configFields: [],
          describe: () => ({ sourceId: "fixture", displayName: "Fixture" }),
          verify: async () => ({ ok: true }),
          isRevokedTokenError,
          strategy: "api_key",
          fromCredentials: async () =>
            baseAuth(new Date(Date.now() + 60 * 60 * 1000).toISOString()),
          multiAccount: false,
        }
      : undefined,
  })

const makeContext = (auth: Oauth2AuthValue) => {
  const save = vi.fn(async () => undefined)
  const markOffline = vi.fn(async () => undefined)
  const ctx: Context<Oauth2AuthValue> = {
    storagePrefix: "test",
    auth,
    authStore: { load: async () => auth, save, markOffline },
    platform: {
      appUrl: "https://app.test",
      publicRealtimeUrl: "wss://public.test",
      storageUrl: "https://storage.test",
      publishGuestRealtimeEvent: async () => undefined,
    },
  }
  return { ctx, save, markOffline }
}
const makeIntegrationWithoutRefresh = () =>
  new Integration<IntegrationDefinition<Record<string, never>, AuthValue>>({
    name: "fixture-without-refresh",
    actions: {},
    handleRequest: async () => "ok",
    disconnect: async () => undefined,
  })

const makeNonOauthContext = (): Context<AuthValue> => ({
  storagePrefix: "test",
  auth: { authType: AuthType.secretText, secretText: "token-1" },
  platform: {
    appUrl: "https://app.test",
    publicRealtimeUrl: "wss://public.test",
    storageUrl: "https://storage.test",
    publishGuestRealtimeEvent: async () => undefined,
  },
})

describe("Integration.ensureFreshAuth", () => {
  test("no-ops when the token is far from expiry and force is not set", async () => {
    const refreshAuth = vi.fn()
    const integration = makeIntegration(refreshAuth)
    const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const { ctx, save } = makeContext(baseAuth(farFuture))

    const result = await integration.ensureFreshAuth(ctx)

    expect(refreshAuth).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(result.auth.tokens.expiresAt).toBe(farFuture)
  })

  test("refreshes and persists when within the proactive-refresh window", async () => {
    const newAuth = baseAuth(
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    )
    const refreshAuth = vi.fn(async () => newAuth)
    const integration = makeIntegration(refreshAuth)
    const soon = new Date(Date.now() + 60 * 1000).toISOString()
    const { ctx, save } = makeContext(baseAuth(soon))

    const result = await integration.ensureFreshAuth(ctx)

    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(newAuth)
    expect(result.auth).toBe(newAuth)
  })

  test("force:true refreshes even when the token is far from expiry", async () => {
    const newAuth = baseAuth(
      new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    )
    const refreshAuth = vi.fn(async () => newAuth)
    const integration = makeIntegration(refreshAuth)
    const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const { ctx, save } = makeContext(baseAuth(farFuture))

    const result = await integration.ensureFreshAuth(ctx, { force: true })

    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(newAuth)
    expect(result.auth).toBe(newAuth)
  })

  test("reactively forces a refresh before retrying an auth-rejected action", async () => {
    const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const refreshedAuth = {
      ...baseAuth(farFuture),
      tokens: { accessToken: "token-2", expiresAt: farFuture },
    }
    const refreshAuth = vi.fn(async () => refreshedAuth)
    const integration = new Integration({
      name: "reactive-refresh-fixture",
      actions: {
        send: ({ ctx }: { ctx: Context<Oauth2AuthValue> }) => {
          if (ctx.auth.tokens.accessToken === "token-1") {
            throw new AuthException("token rejected")
          }
          return ctx.auth.tokens.accessToken
        },
      },
      handleRequest: async () => "ok",
      disconnect: async () => undefined,
      refreshAuth,
    })
    const { ctx, save } = makeContext(baseAuth(farFuture))

    await expect(integration.runAction("send", { ctx })).resolves.toBe(
      "token-2",
    )
    expect(refreshAuth).toHaveBeenCalledExactlyOnceWith({ auth: ctx.auth })
    expect(save).toHaveBeenCalledExactlyOnceWith(refreshedAuth)
  })

  test("replayOnAuthFailure: false sends a rejected write once and rethrows, without refreshing", async () => {
    const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const refreshAuth = vi.fn(async () => baseAuth(farFuture))
    const write = vi.fn(() => {
      throw new AuthException("token rejected")
    })
    const integration = new Integration({
      name: "no-replay-fixture",
      actions: { write },
      handleRequest: async () => "ok",
      disconnect: async () => undefined,
      refreshAuth,
    })
    const { ctx } = makeContext(baseAuth(farFuture))

    await expect(
      integration.runAction("write", { ctx }, { replayOnAuthFailure: false }),
    ).rejects.toBeInstanceOf(AuthException)
    expect(write).toHaveBeenCalledTimes(1)
    expect(refreshAuth).not.toHaveBeenCalled()
  })

  test("replayOnAuthFailure: false still refreshes an expiring token before the one send", async () => {
    const newAuth = baseAuth(
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    )
    const refreshAuth = vi.fn(async () => newAuth)
    const write = vi.fn(() => "ok")
    const integration = new Integration({
      name: "no-replay-proactive-fixture",
      actions: { write },
      handleRequest: async () => "ok",
      disconnect: async () => undefined,
      refreshAuth,
    })
    const { ctx } = makeContext(
      baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
    )

    await integration.runAction(
      "write",
      { ctx },
      { replayOnAuthFailure: false },
    )
    expect(refreshAuth).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
  })

  test("logs at info level when a rejected token is refreshed on demand", async () => {
    const infoSpy = vi
      .spyOn(sdkLogger, "info")
      .mockImplementation(() => undefined)
    try {
      const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      const refreshedAuth = {
        ...baseAuth(farFuture),
        tokens: { accessToken: "token-2", expiresAt: farFuture },
      }
      const integration = new Integration({
        name: "reactive-refresh-log-fixture",
        actions: {
          send: ({ ctx }: { ctx: Context<Oauth2AuthValue> }) => {
            if (ctx.auth.tokens.accessToken === "token-1") {
              throw new AuthException("token rejected")
            }
            return ctx.auth.tokens.accessToken
          },
        },
        handleRequest: async () => "ok",
        disconnect: async () => undefined,
        refreshAuth: async () => refreshedAuth,
      })
      const { ctx } = makeContext(baseAuth(farFuture))

      await integration.runAction("send", { ctx })

      expect(infoSpy).toHaveBeenCalledExactlyOnceWith(
        {
          integration: "reactive-refresh-log-fixture",
          reason: "token rejected",
        },
        "Access token rejected; refreshed it and retrying the call",
      )
    } finally {
      infoSpy.mockRestore()
    }
  })
  test("force:true does not refresh non-oauth2 auth", async () => {
    const refreshAuth = vi.fn(async ({ auth }: { auth: AuthValue }) => auth)
    const integration = new Integration<
      IntegrationDefinition<Record<string, never>, AuthValue>
    >({
      name: "non-oauth-fixture",
      actions: {},
      handleRequest: async () => "ok",
      disconnect: async () => undefined,
      refreshAuth,
    })
    const ctx = makeNonOauthContext()

    const result = await integration.ensureFreshAuth(ctx, { force: true })

    expect(refreshAuth).not.toHaveBeenCalled()
    expect(result.auth).toBe(ctx.auth)
  })

  test("does not proactively refresh when no refresh implementation exists", async () => {
    const integration = makeIntegrationWithoutRefresh()
    const soon = new Date(Date.now() + 60 * 1000).toISOString()
    const { ctx, save } = makeContext(baseAuth(soon))

    const result = await integration.ensureFreshAuth(ctx)

    expect(result.auth).toBe(ctx.auth)
    expect(save).not.toHaveBeenCalled()
  })

  test("force:true rejects when no refresh implementation exists", async () => {
    const integration = makeIntegrationWithoutRefresh()
    const farFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const { ctx } = makeContext(baseAuth(farFuture))

    await expect(
      integration.ensureFreshAuth(ctx, { force: true }),
    ).rejects.toThrow(SdkException)
  })

  test("marks the connection offline and throws on terminal refresh failure", async () => {
    const refreshAuth: RefreshAuthFn = () => {
      throw new AuthException("revoked")
    }
    const integration = makeIntegration(refreshAuth)

    const { ctx, markOffline } = makeContext(
      baseAuth(new Date(Date.now() + 60 * 60 * 1000).toISOString()),
    )

    await expect(
      integration.ensureFreshAuth(ctx, { force: true }),
    ).rejects.toThrow("after 1 attempt(s)")
    expect(markOffline).toHaveBeenCalledTimes(1)
  })

  test("marks the connection offline when its descriptor recognizes a revoked token", async () => {
    const revokedError = new Error("provider token revoked")
    const refreshAuth = vi.fn(() => {
      throw revokedError
    })
    const integration = makeIntegration(
      refreshAuth,
      (error) => error === revokedError,
    )
    const { ctx, markOffline } = makeContext(
      baseAuth(new Date(Date.now() + 60 * 60 * 1000).toISOString()),
    )

    await expect(
      integration.ensureFreshAuth(ctx, { force: true }),
    ).rejects.toThrow("after 1 attempt(s)")
    expect(refreshAuth).toHaveBeenCalledOnce()
    expect(markOffline).toHaveBeenCalledExactlyOnceWith(revokedError)
  })
  test("locks then reloads auth before refreshing to avoid a stale duplicate refresh", async () => {
    const staleAuth = baseAuth(
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    )
    const reloadedAuth = {
      ...baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
      tokens: {
        accessToken: "reloaded-token",
        expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
      },
    }
    const newAuth = baseAuth(
      new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    )
    const refreshAuth = vi.fn(async () => newAuth)
    const integration = makeIntegration(refreshAuth)
    const { ctx, save } = makeContext(staleAuth)
    const load = vi.fn(async () => reloadedAuth)
    const withLock = vi.fn(
      async <T>(fn: () => Promise<T>): Promise<T> => await fn(),
    )
    ctx.authStore = { load, save, withLock }

    await expect(integration.ensureFreshAuth(ctx)).resolves.toMatchObject({
      auth: newAuth,
    })
    expect(withLock).toHaveBeenCalledTimes(1)
    expect(refreshAuth).toHaveBeenCalledWith({ auth: reloadedAuth })
    expect(save).toHaveBeenCalledWith(newAuth)
  })

  test("retries a transient refresh failure with backoff before persisting", async () => {
    vi.useFakeTimers()
    try {
      const newAuth = baseAuth(
        new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      )
      const refreshAuth = vi
        .fn()
        .mockRejectedValueOnce(new Error("network unavailable"))
        .mockResolvedValueOnce(newAuth)
      const integration = makeIntegration(refreshAuth)
      const { ctx, save } = makeContext(
        baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
      )

      const refreshed = integration.ensureFreshAuth(ctx)
      await vi.advanceTimersByTimeAsync(250)

      await expect(refreshed).resolves.toMatchObject({ auth: newAuth })
      expect(refreshAuth).toHaveBeenCalledTimes(2)
      expect(save).toHaveBeenCalledWith(newAuth)
    } finally {
      vi.useRealTimers()
    }
  })

  test("records the terminal verdict on the AuthRefreshException: an AuthException or a revoked-token error is terminal, exhausted transient retries are not", async () => {
    const run = async (
      failure: Error,
      isRevoked?: (error: unknown) => boolean,
    ) => {
      vi.useFakeTimers()
      try {
        const integration = makeIntegration(
          vi.fn().mockRejectedValue(failure),
          isRevoked,
        )
        const { ctx } = makeContext(
          baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
        )
        const settled = integration
          .ensureFreshAuth(ctx)
          .catch((err: unknown) => err)
        await vi.advanceTimersByTimeAsync(750)
        return await settled
      } finally {
        vi.useRealTimers()
      }
    }

    const revoked = new Error("revoked")
    const results = [
      await run(new AuthException("invalid_grant")),
      await run(revoked, (error) => error === revoked),
      await run(new Error("network unavailable")),
    ]

    expect(results.map((r) => (r as AuthRefreshException).isTerminal)).toEqual([
      true,
      true,
      false,
    ])
    expect(isTerminalAuthFailure(results[1])).toBe(true)
    expect(isTerminalAuthFailure(results[2])).toBe(false)
  })

  test("does not mark auth offline after exhausting transient refresh retries", async () => {
    vi.useFakeTimers()
    try {
      const refreshAuth = vi
        .fn()
        .mockRejectedValue(new Error("network unavailable"))
      const integration = makeIntegration(refreshAuth)
      const { ctx, markOffline } = makeContext(
        baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
      )

      const refreshed = integration.ensureFreshAuth(ctx)
      const expectedFailure =
        expect(refreshed).rejects.toBeInstanceOf(AuthRefreshException)
      await vi.advanceTimersByTimeAsync(750)

      await expectedFailure
      expect(refreshAuth).toHaveBeenCalledTimes(3)
      expect(markOffline).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  test("propagates an auth-store save failure after a successful refresh", async () => {
    const newAuth = baseAuth(
      new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    )
    const integration = makeIntegration(async () => newAuth)
    const { ctx, save, markOffline } = makeContext(
      baseAuth(new Date(Date.now() + 60 * 1000).toISOString()),
    )
    const saveError = new Error("auth store unavailable")
    save.mockRejectedValueOnce(saveError)

    await expect(integration.ensureFreshAuth(ctx)).rejects.toBe(saveError)
    expect(markOffline).not.toHaveBeenCalled()
  })
})
