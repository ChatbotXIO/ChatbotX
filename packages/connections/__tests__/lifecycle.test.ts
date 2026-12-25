import { beforeEach, describe, expect, test, vi } from "vitest"
import { disconnect, refresh } from "../src/lifecycle"

const mocks = vi.hoisted(() => ({
  deleteRowByForeignKey: vi.fn(),
  ensureFreshAuth: vi.fn(),
  findById: vi.fn(),
  findByIdForUpdateById: vi.fn(),
  findOrThrow: vi.fn(),
  guardAuthWrite: vi.fn(),
  integrationDisconnect: vi.fn(),
  isManualTokenAuth: vi.fn(),
  loadAuthByForeignKey: vi.fn(),
  recordAuthSaved: vi.fn(),
  resolveAdapter: vi.fn(),
  resolveForeignKey: vi.fn(),
  resolveOwnerId: vi.fn(),
  releasePendingQuota: vi.fn(),
  runExclusive: vi.fn((input: { fn: () => Promise<unknown> }) => input.fn()),
  saveAuthByForeignKey: vi.fn(),
  teardown: vi.fn(),
  transition: vi.fn(),
  tx: { marker: "tx" },
  update: vi.fn(),
  webhookUnsubscribe: vi.fn(),
  withinTransaction: vi.fn(),
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  createPendingRelease: () => ({ current: null }),
  authExpiresAtOf: vi.fn(() => null),
  connectionStateService: {
    markUnhealthy: vi.fn(),
    recordAuthSaved: mocks.recordAuthSaved,
    releasePendingQuota: mocks.releasePendingQuota,
    transition: mocks.transition,
  },
  InvalidConnectionTransitionException: Error,
  isActiveConnectionStatus: vi.fn(() => true),
  resolveForeignKey: mocks.resolveForeignKey,
  resolveOwnerId: mocks.resolveOwnerId,
}))

vi.mock("@chatbotx.io/business/errors", async (importOriginal) => {
  // `toPublicErrorMessage` is pulled from the real module (not stubbed) so
  // these tests exercise its actual sanitization/fallback behavior instead
  // of a fixed literal — see the "sanitizes a provider-side teardown
  // failure" tests below.
  const actual =
    await importOriginal<typeof import("@chatbotx.io/business/errors")>()
  return {
    connectionInactiveException: vi.fn(() => new Error("inactive")),
    connectionManualTokenUpdateRequiredException:
      actual.connectionManualTokenUpdateRequiredException,
    connectionNotConfiguredException: vi.fn(() => new Error("not configured")),
    connectionNotRefreshableException: vi.fn(
      () => new Error("not refreshable"),
    ),
    notFoundException: vi.fn(() => new Error("not found")),
    toPublicErrorMessage: actual.toPublicErrorMessage,
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: vi.fn((callback: (tx: unknown) => Promise<unknown>) =>
      callback(mocks.tx),
    ),
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findById: mocks.findById,
    findByIdForUpdateById: mocks.findByIdForUpdateById,
    update: mocks.update,
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: { runExclusive: mocks.runExclusive },
}))

vi.mock("../src/internal", () => ({
  findOrThrow: mocks.findOrThrow,
  guardAuthWrite: mocks.guardAuthWrite,
  resolveAdapter: mocks.resolveAdapter,
}))

vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const connection = {
  id: "conn-1",
  inboxId: "inbox-1",
  integrationId: null,
  provider: "messenger",
  status: "connected",
  workspaceId: "ws-1",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findOrThrow.mockResolvedValue(connection)
  mocks.findById.mockResolvedValue(connection)
  mocks.loadAuthByForeignKey.mockResolvedValue({ authType: "none" })
  mocks.resolveForeignKey.mockReturnValue("inbox-1")
  mocks.resolveOwnerId.mockResolvedValue("owner-1")
  mocks.resolveAdapter.mockReturnValue({
    integration: {
      ensureFreshAuth: mocks.ensureFreshAuth,
      refreshAuth: vi.fn(),
    },
    provider: { isManualTokenAuth: mocks.isManualTokenAuth },
    store: {
      loadAuthByForeignKey: mocks.loadAuthByForeignKey,
      saveAuthByForeignKey: mocks.saveAuthByForeignKey,
    },
  })
  mocks.ensureFreshAuth.mockImplementation(
    async (context: {
      authStore: { withLock?: (fn: () => Promise<void>) => Promise<void> }
    }) => await context.authStore.withLock?.(async () => undefined),
  )
})

test("manual refresh serializes with worker refreshes on the connection lock", async () => {
  await expect(
    refresh({ connectionId: "conn-1", workspaceId: "ws-1" }),
  ).resolves.toEqual(connection)

  expect(mocks.runExclusive).toHaveBeenCalledWith(
    expect.objectContaining({
      key: "auth:refresh:connection:conn-1",
      timeoutInSeconds: 10,
    }),
  )
})

test("refresh refuses a pasted token with the typed error and never calls ensureFreshAuth", async () => {
  mocks.isManualTokenAuth.mockReturnValue(true)

  await expect(
    refresh({ connectionId: "conn-1", workspaceId: "ws-1" }),
  ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })

  expect(mocks.isManualTokenAuth).toHaveBeenCalledWith({ authType: "none" })
  expect(mocks.ensureFreshAuth).not.toHaveBeenCalled()
})

describe("refresh saves through the write guard", () => {
  const refreshedAuth = { authType: "oauth2", tokens: { accessToken: "new" } }
  beforeEach(() => {
    mocks.isManualTokenAuth.mockReturnValue(false)
    mocks.guardAuthWrite.mockResolvedValue(undefined)
  })

  const runSave = () =>
    mocks.ensureFreshAuth.mockImplementation(
      async (context: {
        authStore: { save: (auth: unknown) => Promise<void> }
      }) => await context.authStore.save(refreshedAuth),
    )

  test("the guard decides, in the write's own transaction, before the row is written", async () => {
    runSave()
    mocks.saveAuthByForeignKey.mockResolvedValue(true)
    mocks.recordAuthSaved.mockResolvedValue(connection)

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.guardAuthWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        connection,
        incoming: refreshedAuth,
        tx: mocks.tx,
        workspaceId: "ws-1",
      }),
    )
    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      refreshedAuth,
      undefined,
      mocks.tx,
    )
    // The health projection runs in the same transaction as the write.
    expect(mocks.recordAuthSaved).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn-1", tx: mocks.tx }),
    )
    expect(mocks.guardAuthWrite.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveAuthByForeignKey.mock.invocationCallOrder[0],
    )
  })

  test("a pasted token is never saved as a refresh result", async () => {
    runSave()
    mocks.isManualTokenAuth.mockImplementation(
      (auth: { tokens?: { accessToken?: string } }) =>
        auth.tokens?.accessToken === "new",
    )

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
  })

  test("a refresh that reloaded a just-converted token never overwrites a newer replacement written before the save", async () => {
    const converted = { authType: "oauth2", tokens: { accessToken: "A" } }
    const replacement = { authType: "oauth2", tokens: { accessToken: "B" } }
    mocks.ensureFreshAuth.mockImplementation(
      async (context: {
        authStore: {
          load: () => Promise<unknown>
          save: (auth: unknown) => Promise<void>
        }
      }) => {
        await context.authStore.load()
        await context.authStore.save(converted)
      },
    )
    // refresh() reads the login, the attempt's reload sees A, and the save's
    // locked read sees B.
    mocks.loadAuthByForeignKey
      .mockResolvedValueOnce({
        authType: "oauth2",
        tokens: { accessToken: "L" },
      })
      .mockResolvedValueOnce(converted)
      .mockResolvedValue(replacement)

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
  })

  test("a refused write (the Page was converted to a pasted token while the refresh ran) is never saved", async () => {
    runSave()
    mocks.guardAuthWrite.mockRejectedValue(new Error("manual token"))

    await expect(
      refresh({ connectionId: "conn-1", workspaceId: "ws-1" }),
    ).rejects.toThrow("manual token")

    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
  })
})

describe("a terminal refresh failure is recorded only for the auth it started from", () => {
  const started = { authType: "oauth2", tokens: { accessToken: "old" } }
  const failTerminally = () =>
    mocks.ensureFreshAuth.mockImplementation(
      async (context: {
        authStore: {
          load: () => Promise<unknown>
          markOffline: () => Promise<void>
        }
      }) => {
        await context.authStore.load()
        await context.authStore.markOffline()
      },
    )

  beforeEach(() => {
    mocks.isManualTokenAuth.mockReturnValue(false)
    mocks.loadAuthByForeignKey.mockResolvedValue(started)
    mocks.transition.mockResolvedValue(connection)
  })

  test("marks the connection unhealthy under the Connection lock while the stored auth is unchanged", async () => {
    failTerminally()

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.findByIdForUpdateById).toHaveBeenCalledWith(
      { id: "conn-1" },
      mocks.tx,
    )
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "auth.revoked",
        tx: mocks.tx,
      }),
    )
    expect(
      mocks.findByIdForUpdateById.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.transition.mock.invocationCallOrder[0])
  })

  test("a failure that arrives after the Page was converted to a pasted token changes nothing", async () => {
    failTerminally()
    // The first load (the attempt's) sees the old login; the lock-time read sees the pasted token.
    mocks.loadAuthByForeignKey
      .mockResolvedValueOnce(started)
      .mockResolvedValueOnce(started)
      .mockResolvedValue({
        authType: "oauth2",
        tokens: { accessToken: "pasted" },
      })
    mocks.isManualTokenAuth.mockImplementation(
      (auth: { tokens?: { accessToken?: string } }) =>
        auth.tokens?.accessToken === "pasted",
    )

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("nor does one that arrives after a newer auth was written (a reconnect)", async () => {
    failTerminally()
    mocks.loadAuthByForeignKey
      .mockResolvedValueOnce(started)
      .mockResolvedValueOnce(started)
      .mockResolvedValue({ authType: "oauth2", tokens: { accessToken: "new" } })

    await refresh({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.transition).not.toHaveBeenCalled()
  })
})

describe("disconnect", () => {
  const messengerAuth = { authType: "none" as const }

  beforeEach(() => {
    mocks.resolveAdapter.mockReturnValue({
      integration: { disconnect: mocks.integrationDisconnect },
      provider: { webhook: { unsubscribe: mocks.webhookUnsubscribe } },
      store: {
        loadAuthByForeignKey: mocks.loadAuthByForeignKey,
        deleteRowByForeignKey: mocks.deleteRowByForeignKey,
      },
      teardown: mocks.teardown,
    })
    mocks.loadAuthByForeignKey.mockResolvedValue(messengerAuth)
    mocks.transition.mockResolvedValue(connection)
    mocks.teardown.mockResolvedValue({
      skipGenericRemoteTeardown: true,
      withinTransaction: mocks.withinTransaction,
    })
  })

  // The engine's generic `DELETE /v1/connections/{id}` path defers to the
  // adapter's `teardown` hook (Messenger's shared-Page-webhook preservation,
  // coexist teardown, `MetaCapiEvent`/tag cleanup — see
  // `messenger-teardown.ts`) instead of always running the generic
  // `integration.disconnect` + `provider.webhook.unsubscribe` + store-row-
  // delete sequence.
  test("messenger disconnect runs the adapter's teardown hook instead of the generic remote teardown", async () => {
    await disconnect({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.teardown).toHaveBeenCalledWith({
      connection,
      auth: messengerAuth,
    })
    expect(mocks.withinTransaction).toHaveBeenCalledWith(mocks.tx)
    expect(mocks.integrationDisconnect).not.toHaveBeenCalled()
    expect(mocks.webhookUnsubscribe).not.toHaveBeenCalled()
  })

  test("falls back to the generic remote teardown when the hook doesn't skip it", async () => {
    mocks.teardown.mockResolvedValue({
      skipGenericRemoteTeardown: false,
      withinTransaction: mocks.withinTransaction,
    })

    await disconnect({ connectionId: "conn-1", workspaceId: "ws-1" })

    expect(mocks.integrationDisconnect).toHaveBeenCalledWith(messengerAuth)
    expect(mocks.webhookUnsubscribe).toHaveBeenCalledWith({
      auth: messengerAuth,
    })
    expect(mocks.withinTransaction).toHaveBeenCalledWith(mocks.tx)
  })

  test("runs the hook's afterCommit only after the transaction committed, and its failure never fails the disconnect", async () => {
    const order: string[] = []
    mocks.releasePendingQuota.mockImplementation(() => {
      order.push("committed")
      return Promise.resolve()
    })
    const afterCommit = vi.fn(() => {
      order.push("afterCommit")
      return Promise.reject(new Error("meta down"))
    })
    mocks.teardown.mockResolvedValue({
      skipGenericRemoteTeardown: false,
      withinTransaction: mocks.withinTransaction,
      afterCommit,
    })

    await expect(
      disconnect({ connectionId: "conn-1", workspaceId: "ws-1" }),
    ).resolves.toBe(connection)

    expect(order).toEqual(["committed", "afterCommit"])
  })

  test("persists a provider-side teardown failure to Connection.lastError instead of failing the disconnect", async () => {
    mocks.teardown.mockRejectedValue(new Error("Graph API down"))

    const result = await disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })

    expect(result).toBe(connection)
    // `toPublicErrorMessage` is the real implementation here (see the
    // `@chatbotx.io/business/errors` mock above): a plain `Error` is not a
    // `ChatbotXException`, so it always collapses to the call site's
    // fallback string rather than leaking the thrown message verbatim.
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-1",
        values: { lastError: "Provider-side teardown failed" },
      }),
      mocks.tx,
    )
  })

  test("sanitizes a provider-side teardown failure before persisting it as Connection.lastError", async () => {
    // Exercises the generic `adapter.integration.disconnect` teardown step
    // (needs `skipGenericRemoteTeardown: false` so it actually runs).
    mocks.teardown.mockResolvedValue({
      skipGenericRemoteTeardown: false,
      withinTransaction: mocks.withinTransaction,
    })
    const sensitiveMessage =
      "Postgres connection string: postgres://user:pass@host/db"
    mocks.integrationDisconnect.mockRejectedValue(new Error(sensitiveMessage))

    await disconnect({ connectionId: "conn-1", workspaceId: "ws-1" })

    const [updateArgs] = mocks.update.mock.calls.at(-1) as [
      { values: { lastError: string } },
    ]
    // Raw internal text never reaches the persisted `lastError` …
    expect(updateArgs.values.lastError).not.toContain(sensitiveMessage)
    expect(updateArgs.values.lastError).not.toContain("user:pass")
    // … it is replaced by the real `toPublicErrorMessage` fallback for a
    // plain (non-`ChatbotXException`) `Error`.
    expect(updateArgs.values.lastError).toBe("Provider-side teardown failed")
  })

  test("never releases the pending quota when the transaction rolls back", async () => {
    mocks.update.mockResolvedValue(connection)
    mocks.withinTransaction.mockRejectedValue(new Error("constraint violation"))

    await expect(
      disconnect({ connectionId: "conn-1", workspaceId: "ws-1" }),
    ).rejects.toThrow("constraint violation")

    expect(mocks.releasePendingQuota).not.toHaveBeenCalled()
  })
})
