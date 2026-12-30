import { channelLimitReachedException } from "@chatbotx.io/business/errors"
import { ConnectionProviderRejectedError, SdkException } from "@chatbotx.io/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const SESSION_STATE_PATTERN = /^[^.]+\.nonce-abc$/

const mocks = vi.hoisted(() => ({
  assertIssuerLive: vi.fn(async () => undefined),
  resolveIssuerPolicy: vi.fn(async () => ({ supportConsentRequired: true })),
  consumeLink: vi.fn(async () => ({})),
  toChannelTypeMock: (provider: string) =>
    provider === "instagramFacebook" ? "instagram" : provider,
  findByIdForWorkspace: vi.fn(),
  findById: vi.fn(),
  findByProviderSourceId: vi.fn(),
  findByProviderAndSourceIdAnyWorkspace: vi.fn(async () => undefined),
  findByProviderAndSourceIdsAnyWorkspace: vi.fn(async () => []),
  insert: vi.fn(),
  update: vi.fn(async () => undefined),
  findOwnerUserIdByWorkspaceId: vi.fn(async () => "owner-1"),
  transition: vi.fn(async (input: Record<string, unknown>) => ({
    id: input.connectionId,
    status: "connected",
  })),
  markUnhealthy: vi.fn(async (input: Record<string, unknown>) => ({
    id: input.connectionId,
    status: "needs_reauth",
  })),
  compensateQuotaConsumption: vi.fn(async () => undefined),
  releasePendingQuota: vi.fn(async () => undefined),
  recordAuthSaved: vi.fn(async (input: Record<string, unknown>) => ({
    id: input.connectionId,
    status: "connected",
  })),
  loadAuthByForeignKey: vi.fn(async () => ({ authType: "none" })),
  isManualTokenAuth: vi.fn((_auth: unknown) => false),
  authWriteGuard: vi.fn(async (_input: unknown) => undefined),
  saveAuthByForeignKey: vi.fn(async () => true),
  deleteRowByForeignKey: vi.fn(async () => undefined),
  insertRow: vi.fn(async () => ({ id: "sat-1", integrationId: "int-1" })),
  disconnect: vi.fn(async () => undefined),
  unsubscribe: vi.fn(async () => undefined),
  subscribe: vi.fn(async () => undefined),
  verify: vi.fn(async () => ({ ok: true })),
  ensureFreshAuth: vi.fn(async () => undefined),
  fromCredentials: vi.fn(async () => ({
    authType: "secretText",
    secretText: "sk-live",
  })),
  isUniqueViolationError: vi.fn(
    (_err?: unknown, _constraint?: string) => false,
  ),
  transaction: vi.fn(async (fn: (tx: unknown) => unknown) => await fn("tx")),
  compensateWorkspaceQuota: vi.fn(async () => undefined),
  createSession: vi.fn(),
  findByNonce: vi.fn(),
  submitInput: vi.fn(),
  claimAuthorization: vi.fn(),
  attachAuthorization: vi.fn(),
  recordResults: vi.fn(),
  completeReconnect: vi.fn(),
  lockConnection: vi.fn(async () => undefined),
  releaseAuthorization: vi.fn(),
  storeAuthorization: vi.fn(),
  failSession: vi.fn(),
  authorizeUrl: vi.fn(() => "https://provider.example.com/authorize"),
  exchangeCode: vi.fn(async () => ({
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "tok" },
  })),
  listCandidates: vi.fn(async () => [
    { sourceId: "page-1", displayName: "Page One" },
  ]),
  encryptObject: vi.fn(async () => ({
    iv: "iv",
    ciphertext: "c",
    keyId: "k",
  })),
  decryptObject: vi.fn(),
  findSessionByIdForWorkspace: vi.fn(),
  claimTarget: vi.fn(async () => true),
  releaseTarget: vi.fn(async () => undefined),
  inboxCreate: vi.fn(async () => ({
    inbox: { id: "inbox-new" },
    wasCreated: true,
  })),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  toLoggableDatabaseError: vi.fn((err: unknown) => err),
  recordAuthorization: vi.fn(async () => undefined),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByIdForWorkspace: mocks.findByIdForWorkspace,
    findById: mocks.findById,
    findByProviderSourceId: mocks.findByProviderSourceId,
    findByProviderAndSourceIdAnyWorkspace:
      mocks.findByProviderAndSourceIdAnyWorkspace,
    findByProviderAndSourceIdsAnyWorkspace:
      mocks.findByProviderAndSourceIdsAnyWorkspace,
    findByIdForUpdateById: mocks.lockConnection,
    insert: mocks.insert,
    update: mocks.update,
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
  isUniqueViolationError: mocks.isUniqueViolationError,
  toLoggableDatabaseError: mocks.toLoggableDatabaseError,
}))

vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    encryptObject: mocks.encryptObject,
    decryptObject: mocks.decryptObject,
  },
}))

vi.mock("@chatbotx.io/business/inbox/service", () => ({
  inboxService: { create: mocks.inboxCreate },
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: { recordConnectionAuthorization: mocks.recordAuthorization },
}))
vi.mock("@chatbotx.io/business/workspace", () => ({
  compensateWorkspaceQuotaConsumption: mocks.compensateWorkspaceQuota,
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  createPendingRelease: () => ({ current: null }),
  authExpiresAtOf: (auth: {
    authType: string
    tokens?: { expiresAt?: string }
  }) =>
    auth.authType === "oauth2" && auth.tokens?.expiresAt
      ? new Date(auth.tokens.expiresAt)
      : null,
  connectionStateService: {
    transition: mocks.transition,
    markUnhealthy: mocks.markUnhealthy,
    compensateQuotaConsumption: mocks.compensateQuotaConsumption,
    releasePendingQuota: mocks.releasePendingQuota,
    recordAuthSaved: mocks.recordAuthSaved,
  },
  InvalidConnectionTransitionException: Error,
  // These six are real (unmocked) functions from `@chatbotx.io/business/
  // connection`'s `upsert.ts` — this file mocks that whole package so
  // `connect-session-flow.ts`, `lifecycle.ts`, and `credentials.ts`'s
  // other imports from it (`connectionStateService`, the exception
  // classes) stay test doubles too, which means these six can't be
  // individually un-mocked via `importOriginal` without pulling in
  // `upsert.ts`'s real `@chatbotx.io/database/*` imports (schema, pool) for
  // real. So they're hand-mirrored here, wired to this file's own
  // `mocks.*` stand-ins for the DB/quota primitives they call.
  // `withQuotaCompensation`'s actual logic has its own direct unit tests in
  // `upsert.test.ts` — this copy exists only so the connections-layer
  // assertions below (e.g. "compensates on transaction failure") have
  // something to call through to, not as the source of truth for its
  // correctness.
  resolveForeignKey: (connection: {
    inboxId?: string | null
    integrationId?: string | null
  }) => connection.inboxId ?? connection.integrationId ?? null,
  resolveOwnerId: async (connection: { kind: string; workspaceId: string }) =>
    connection.kind === "channel"
      ? await mocks.findOwnerUserIdByWorkspaceId({
          workspaceId: connection.workspaceId,
        })
      : undefined,
  toChannelType: mocks.toChannelTypeMock,
  withQuotaCompensation: async (
    input: {
      ownerId: string | undefined
      quotaConsumption: {
        consumed: boolean
        workspaceId?: string
        workspaceUsageIncremented: boolean
      }
      context: Record<string, unknown>
    },
    operation: () => Promise<unknown>,
  ) => {
    try {
      return await operation()
    } catch (err) {
      const { ownerId, quotaConsumption } = input
      if (
        quotaConsumption.consumed &&
        quotaConsumption.workspaceId &&
        ownerId
      ) {
        try {
          await mocks.compensateQuotaConsumption({
            ownerId,
            workspaceId: quotaConsumption.workspaceId,
            workspaceUsageIncremented:
              quotaConsumption.workspaceUsageIncremented,
          })
        } catch (compensationErr) {
          mocks.loggerError(
            {
              err: compensationErr,
              ...input.context,
              workspaceId: quotaConsumption.workspaceId,
              ownerId,
            },
            "connection: quota compensation failed",
          )
        }
      }
      throw err
    }
  },
  saveOrInsertSatellite: async (input: {
    tx: unknown
    inboxId?: string | null
    auth: unknown
    descriptor: { sourceId: string; displayName: string }
    extraConfig: Record<string, unknown>
    existing?: { inboxId?: string | null; integrationId?: string | null }
    store: {
      saveAuthByForeignKey: typeof mocks.saveAuthByForeignKey
      insertRow: typeof mocks.insertRow
      duplicateConstraint?: string
    }
    kind: string
    workspaceId: string
  }) => {
    const existingForeignKey = input.existing
      ? (input.existing.inboxId ?? input.existing.integrationId ?? null)
      : null
    if (
      existingForeignKey &&
      (await input.store.saveAuthByForeignKey(
        existingForeignKey,
        input.workspaceId,
        input.auth,
        input.extraConfig,
        input.tx,
      ))
    ) {
      return input.existing?.integrationId ?? undefined
    }
    try {
      const inserted = await input.store.insertRow(
        {
          kind: input.kind,
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          auth: input.auth,
          descriptor: input.descriptor,
          config: input.extraConfig,
        },
        input.tx,
      )
      return inserted.integrationId
    } catch (err) {
      if (
        input.store.duplicateConstraint &&
        mocks.isUniqueViolationError(err, input.store.duplicateConstraint)
      ) {
        throw Object.assign(
          new Error("This provider is already connected in this workspace."),
          { code: "connectionAlreadyConnected", httpStatusCode: 409 },
        )
      }
      throw err
    }
  },
  upsertConnectionRow: async (input: {
    tx: unknown
    workspaceId: string
    provider: string
    kind: string
    descriptor: { sourceId: string; displayName: string }
    auth: unknown
    extraConfig: Record<string, unknown>
    existing:
      | {
          id: string
          workspaceId: string
          inboxId?: string | null
          integrationId?: string | null
        }
      | undefined
    store: {
      saveAuthByForeignKey: typeof mocks.saveAuthByForeignKey
      insertRow: typeof mocks.insertRow
      duplicateConstraint?: string
    }
    ownerId: string | undefined
    quotaConsumption: Record<string, unknown>
    actorUserId?: string | null
    inboxId?: string | null
  }) => {
    const existingForeignKey = input.existing
      ? (input.existing.inboxId ?? input.existing.integrationId ?? null)
      : null
    let integrationId: string | undefined
    if (
      existingForeignKey &&
      (await input.store.saveAuthByForeignKey(
        existingForeignKey,
        input.workspaceId,
        input.auth,
        input.extraConfig,
        input.tx,
      ))
    ) {
      integrationId = input.existing?.integrationId ?? undefined
    } else {
      try {
        const inserted = await input.store.insertRow(
          {
            kind: input.kind,
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
            auth: input.auth,
            descriptor: input.descriptor,
            config: input.extraConfig,
          },
          input.tx,
        )
        integrationId = inserted.integrationId
      } catch (err) {
        if (
          input.store.duplicateConstraint &&
          mocks.isUniqueViolationError(err, input.store.duplicateConstraint)
        ) {
          throw Object.assign(
            new Error("This provider is already connected in this workspace."),
            { code: "connectionAlreadyConnected", httpStatusCode: 409 },
          )
        }
        throw err
      }
    }

    if (input.existing) {
      await mocks.update(
        {
          id: input.existing.id,
          workspaceId: input.existing.workspaceId,
          values: {
            inboxId: input.inboxId ?? input.existing.inboxId,
            integrationId: integrationId ?? null,
            displayName: input.descriptor.displayName,
            lastError: null,
          },
        },
        input.tx,
      )
      return await mocks.transition({
        connectionId: input.existing.id,
        event: "connect.completed",
        ownerId: input.ownerId,
        tx: input.tx,
        quotaConsumption: input.quotaConsumption,
      })
    }

    let created: { id: string }
    try {
      created = await mocks.insert(
        {
          workspaceId: input.workspaceId,
          provider: input.provider,
          kind: input.kind,
          channel:
            input.kind === "channel"
              ? mocks.toChannelTypeMock(input.provider)
              : null,
          sourceId: input.descriptor.sourceId,
          displayName: input.descriptor.displayName,
          inboxId: input.inboxId ?? null,
          integrationId: integrationId ?? null,
          status: "disconnected",
          statusReason: "manual",
          disconnectedAt: new Date(),
          createdBy: input.actorUserId ?? null,
        },
        input.tx,
      )
    } catch (err) {
      if (
        mocks.isUniqueViolationError(
          err,
          "Connection_workspaceId_provider_sourceId_key",
        )
      ) {
        throw Object.assign(
          new Error("This provider is already connected in this workspace."),
          { code: "connectionAlreadyConnected", httpStatusCode: 409 },
        )
      }
      throw err
    }
    return await mocks.transition({
      connectionId: created.id,
      event: "connect.completed",
      ownerId: input.ownerId,
      tx: input.tx,
      quotaConsumption: input.quotaConsumption,
    })
  },
  isActiveConnectionStatus: (status: string) =>
    status === "connected" || status === "degraded",
}))

vi.mock("@chatbotx.io/business/connect-link/issuer-access", () => ({
  resolveIssuerPolicy: mocks.resolveIssuerPolicy,
}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: {
    assertIssuerLive: mocks.assertIssuerLive,
    consumeOrThrow: mocks.consumeLink,
  },
}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    create: mocks.createSession,
    findByNonce: mocks.findByNonce,
    findByIdForWorkspace: mocks.findSessionByIdForWorkspace,
    claimTarget: mocks.claimTarget,
    releaseTarget: mocks.releaseTarget,
    releaseAuthorization: mocks.releaseAuthorization,
    storeAuthorization: mocks.storeAuthorization,
    submitInput: mocks.submitInput,
    claimAuthorization: mocks.claimAuthorization,
    attachAuthorization: mocks.attachAuthorization,
    recordResults: mocks.recordResults,
    completeReconnect: mocks.completeReconnect,
    fail: mocks.failSession,
  },
}))

vi.mock("@chatbotx.io/business/errors", () => {
  class TestChatbotXException extends Error {
    code: string
    httpStatusCode: number
    constructor(message: string, code: string, httpStatusCode = 400) {
      super(message)
      this.code = code
      this.httpStatusCode = httpStatusCode
    }
  }
  return {
    ChatbotXException: TestChatbotXException,
    channelLimitReachedException: () =>
      new TestChatbotXException(
        "Channel limit reached for this plan",
        "channelLimitReached",
        409,
      ),
    connectionInactiveException: () =>
      new TestChatbotXException(
        "This connection is not active.",
        "connectionInactive",
        409,
      ),
    connectionNotConfiguredException: (provider: string) =>
      new TestChatbotXException(
        `Connection provider "${provider}" is not configured.`,
        "connectionNotConfigured",
        400,
      ),
    connectionManualTokenUpdateRequiredException: () =>
      new TestChatbotXException(
        "This connection uses a pasted token.",
        "connectionManualTokenUpdateRequired",
        409,
      ),
    connectionNotRefreshableException: (provider: string) =>
      new TestChatbotXException(
        `Connection provider "${provider}" does not support refresh.`,
        "connectionNotRefreshable",
        400,
      ),
    connectionAlreadyConnectedException: () =>
      new TestChatbotXException(
        "This provider is already connected in this workspace.",
        "connectionAlreadyConnected",
        409,
      ),
    connectionWrongStrategyException: (provider: string) =>
      new TestChatbotXException(
        `Connection provider "${provider}" does not accept direct credentials.`,
        "connectionWrongStrategy",
        400,
      ),
    connectionCredentialsRejectedException: (message: string) =>
      new TestChatbotXException(message, "connectionCredentialsRejected", 400),
    connectionProviderUnavailableException: (httpStatusCode: 502 | 503) =>
      new TestChatbotXException(
        "The provider is temporarily unavailable. Please try again.",
        "connectionProviderUnavailable",
        httpStatusCode,
      ),
    connectionNotOAuthException: (provider: string) =>
      new TestChatbotXException(
        `Connection provider "${provider}" does not support an OAuth connect flow.`,
        "connectionNotOAuth",
        400,
      ),
    connectionStateMismatchException: () =>
      new TestChatbotXException(
        "This connect session could not be verified.",
        "connectionStateMismatch",
        400,
      ),
    connectionNoCandidatesException: () =>
      new TestChatbotXException(
        "No connectable accounts were found for this authorization.",
        "connectionNoCandidates",
        400,
      ),
    connectionIdentityMismatchException: () =>
      new TestChatbotXException(
        "The reauthorized account does not match the connection being reconnected.",
        "connectionIdentityMismatch",
        400,
      ),
    connectSessionExpiredException: (message: string) =>
      new TestChatbotXException(message, "connectSessionExpired", 400),
    validationException: (field: string, message: string) => {
      const error = new TestChatbotXException(message, "validation", 422)
      return Object.assign(error, { field })
    },
    toPublicErrorMessage: (error: unknown, fallback: string) =>
      error instanceof Error ? error.message : fallback,
    notFoundException: (message: string) =>
      new TestChatbotXException(message, "notFound", 404),
  }
})

let refreshAuthHandler: unknown = vi.fn()

const mockAdapter = {
  provider: {
    kind: "channel",
    strategy: "api_key",
    configFields: [
      { name: "apiKey", type: "secret", required: true, labelKey: "x" },
    ],
    webhook: { unsubscribe: mocks.unsubscribe, subscribe: mocks.subscribe },
    verify: mocks.verify,
    fromCredentials: mocks.fromCredentials,
    describe: () => ({ sourceId: "workspace", displayName: "Test Provider" }),
    isManualTokenAuth: mocks.isManualTokenAuth,
    authorizeUrl: mocks.authorizeUrl,
    exchangeCode: mocks.exchangeCode,
    listCandidates: mocks.listCandidates,
    multiAccount: true,
  },
  authWriteGuard: mocks.authWriteGuard,
  integration: {
    disconnect: mocks.disconnect,
    ensureFreshAuth: mocks.ensureFreshAuth,
    get refreshAuth() {
      return refreshAuthHandler
    },
  },
  store: {
    loadAuthByForeignKey: mocks.loadAuthByForeignKey,
    saveAuthByForeignKey: mocks.saveAuthByForeignKey,
    deleteRowByForeignKey: mocks.deleteRowByForeignKey,
    insertRow: mocks.insertRow,
    onDisconnect: "delete_row",
    duplicateConstraint: "Test_workspaceId_key",
  },
}

vi.mock("../src/registry", () => ({
  CONNECTION_REGISTRY: new Proxy(
    {},
    {
      get: (_target, provider) => {
        if (provider === "unregistered") {
          return null
        }
        return provider === "chatbotx"
          ? { ...mockAdapter, store: undefined }
          : mockAdapter
      },
    },
  ),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: mocks.loggerWarn, error: mocks.loggerError, info: vi.fn() },
}))

const { connectionService } = await import("../src/service")

const baseConnection = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "conn-1",
  workspaceId: "ws-1",
  provider: "messenger",
  kind: "channel",
  status: "connected",
  inboxId: "inbox-1",
  integrationId: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  refreshAuthHandler = vi.fn()
  mockAdapter.provider.kind = "channel"
  mocks.findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
  mocks.loadAuthByForeignKey.mockResolvedValue({ authType: "none" })
  mocks.authWriteGuard.mockResolvedValue(undefined)
  mocks.isManualTokenAuth.mockImplementation(
    (auth) => (auth as { manual?: boolean }).manual === true,
  )
  mocks.saveAuthByForeignKey.mockResolvedValue(true)
  mocks.verify.mockResolvedValue({ ok: true })
  mocks.fromCredentials.mockResolvedValue({
    authType: "secretText",
    secretText: "sk-live",
  })
  mocks.isUniqueViolationError.mockReturnValue(false)
  mocks.update.mockResolvedValue(baseConnection())
  mocks.findByProviderSourceId.mockResolvedValue(undefined)
  mocks.findByProviderAndSourceIdAnyWorkspace.mockResolvedValue(undefined)
  mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([])
  mocks.insertRow.mockResolvedValue({ id: "sat-1", integrationId: "int-1" })
  mocks.insert.mockImplementation(async (values: Record<string, unknown>) => ({
    id: "conn-new",
    ...values,
  }))
  mocks.transition.mockImplementation(async (input) => ({
    id: input.connectionId,
    status: "disconnected",
  }))
  mocks.markUnhealthy.mockImplementation(async (input) => ({
    id: input.connectionId,
    status: "needs_reauth",
  }))
  mocks.authorizeUrl.mockReturnValue("https://provider.example.com/authorize")
  mocks.exchangeCode.mockResolvedValue({
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "tok" },
  })
  mocks.listCandidates.mockResolvedValue([
    { sourceId: "page-1", displayName: "Page One" },
  ])
  mocks.encryptObject.mockResolvedValue({
    iv: "iv",
    ciphertext: "c",
    keyId: "k",
  })
  mocks.createSession.mockImplementation(
    async (input: {
      id: string
      nextAction: (nonce: string) => unknown
      workspaceId: string
      provider: string
    }) => ({
      session: {
        id: input.id,
        workspaceId: input.workspaceId,
        provider: input.provider,
        nextAction: input.nextAction("nonce-abc"),
      },
      nonce: "nonce-abc",
    }),
  )

  mocks.findByNonce.mockResolvedValue({
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    purpose: "connect",
    actorUserId: "user-1",
    status: "pending",
  })
  mocks.claimAuthorization.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      workspaceId: input.workspaceId,
      provider: "messenger",
      status: "authorized",
    }),
  )
  mocks.attachAuthorization.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      status: "awaiting_selection",
      targets: input.targets,
    }),
  )
  mocks.failSession.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      status: "failed",
    }),
  )
  mocks.findById.mockResolvedValue(baseConnection())
  mocks.recordResults.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      status: "completed",
    }),
  )

  mocks.completeReconnect.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      status: "completed",
      results: [input.result],
    }),
  )
  mocks.storeAuthorization.mockImplementation(
    async (input: Record<string, unknown>) => ({
      id: input.id,
      workspaceId: input.workspaceId,
      provider: "messenger",
      purpose: "connect",
      actorUserId: "user-1",
      status: "authorized",
      encryptedAuth: input.encryptedAuth,
    }),
  )
})

describe("ConnectionService.disconnect", () => {
  it("throws notFound when the connection does not belong to the workspace", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)
    await expect(
      connectionService.disconnect({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("Connection not found")
  })

  it("calls provider disconnect + webhook unsubscribe, transitions, then deletes the satellite row", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    const result = await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.loadAuthByForeignKey).toHaveBeenCalledWith("inbox-1", "ws-1")
    expect(mocks.disconnect).toHaveBeenCalledWith({ authType: "none" })
    expect(mocks.unsubscribe).toHaveBeenCalledWith({
      auth: { authType: "none" },
    })
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "user.disconnect",
      ownerId: "owner-1",
      tx: "tx",
      pendingRelease: { current: null },
    })
    expect(result.status).toBe("disconnected")
  })

  it("never resolves an ownerId (channels quota) for a kind:integration connection", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({
        kind: "integration",
        inboxId: null,
        integrationId: "int-1",
      }),
    )
    await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.findOwnerUserIdByWorkspaceId).not.toHaveBeenCalled()
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "user.disconnect",
      ownerId: undefined,
      tx: "tx",
      pendingRelease: { current: null },
    })
  })

  it("finishes local cleanup even when provider-side teardown fails, recording the error instead of blocking", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.disconnect.mockRejectedValue(new Error("upstream 500"))

    const result = await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })

    expect(result.status).toBe("disconnected")
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "user.disconnect",
      ownerId: "owner-1",
      tx: "tx",
      pendingRelease: { current: null },
    })
    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "conn-1",
        workspaceId: "ws-1",
        values: { lastError: "upstream 500" },
      },
      "tx",
    )
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({ message: "upstream 500" }),
        connectionId: "conn-1",
        provider: "messenger",
      },
      "connection disconnect: provider-side disconnect failed",
    )
  })

  it("finishes local cleanup when provider authentication is unavailable", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.loadAuthByForeignKey.mockResolvedValueOnce(null)

    await expect(
      connectionService.disconnect({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).resolves.toMatchObject({ status: "disconnected" })

    expect(mocks.disconnect).not.toHaveBeenCalled()
    expect(mocks.unsubscribe).not.toHaveBeenCalled()
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalled()
    expect(mocks.transition).toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        values: {
          lastError: "Provider authentication was unavailable for teardown",
        },
      }),
      "tx",
    )
  })

  it("finishes local cleanup when both provider disconnect and webhook unsubscribe fail, recording both errors", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.disconnect.mockRejectedValueOnce(
      new Error("provider disconnect failed"),
    )
    mocks.unsubscribe.mockRejectedValueOnce(new Error("unsubscribe failed"))

    const result = await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })

    expect(result.status).toBe("disconnected")
    expect(mocks.unsubscribe).toHaveBeenCalledWith({
      auth: { authType: "none" },
    })
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalled()
    expect(mocks.transition).toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "conn-1",
        workspaceId: "ws-1",
        values: {
          lastError: "provider disconnect failed; unsubscribe failed",
        },
      },
      "tx",
    )
  })

  it("still calls webhook unsubscribe when provider disconnect fails, then finishes local cleanup anyway (I11)", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.disconnect.mockRejectedValueOnce(
      new Error("Method is not implemented."),
    )
    mocks.unsubscribe.mockResolvedValueOnce(undefined)

    const result = await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })

    expect(result.status).toBe("disconnected")
    expect(mocks.unsubscribe).toHaveBeenCalledWith({
      auth: { authType: "none" },
    })
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalled()
  })

  it("still calls provider disconnect when webhook unsubscribe fails, then finishes local cleanup anyway", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.disconnect.mockResolvedValueOnce(undefined)
    mocks.unsubscribe.mockRejectedValueOnce(new Error("unsubscribe failed"))

    const result = await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })

    expect(result.status).toBe("disconnected")
    expect(mocks.disconnect).toHaveBeenCalledWith({ authType: "none" })
    expect(mocks.deleteRowByForeignKey).toHaveBeenCalled()
  })

  it("leaves Connection.lastError null when teardown succeeds (no spurious error stored)", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.disconnect.mockResolvedValueOnce(undefined)
    mocks.unsubscribe.mockResolvedValueOnce(undefined)
    await connectionService.disconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe("ConnectionService.refresh", () => {
  it("throws connectionInactive for a disconnected connection", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ status: "disconnected" }),
    )
    await expect(
      connectionService.refresh({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "connectionInactive" })
  })

  it("throws connectionNotRefreshable when the provider has no refreshAuth", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    refreshAuthHandler = undefined
    await expect(
      connectionService.refresh({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "connectionNotRefreshable" })
  })

  it("calls ensureFreshAuth with force:true and returns the reloaded connection", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.findById.mockResolvedValue(baseConnection({ status: "connected" }))
    const result = await connectionService.refresh({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.ensureFreshAuth).toHaveBeenCalledWith(
      expect.objectContaining({ auth: { authType: "none" } }),
      { force: true },
    )
    expect(result.id).toBe("conn-1")
  })

  it("authStore.save persists via saveAuthByForeignKey and records authExpiresAt", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.findById.mockResolvedValue(baseConnection())
    mocks.ensureFreshAuth.mockImplementation(async (ctx) => {
      await ctx.authStore.save({
        authType: "oauth2",
        tokens: { accessToken: "new", expiresAt: "2030-01-01T00:00:00.000Z" },
      })
    })
    await connectionService.refresh({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      expect.objectContaining({ authType: "oauth2" }),
      undefined,
      expect.anything(),
    )
    // The provider's write guard saw the same auth in the write's transaction.
    expect(mocks.authWriteGuard).toHaveBeenCalledWith(
      expect.objectContaining({
        incoming: expect.objectContaining({ authType: "oauth2" }),
      }),
    )
    expect(mocks.recordAuthSaved).toHaveBeenCalledWith({
      connectionId: "conn-1",
      authExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
      tx: expect.anything(),
    })
  })

  it("keeps rotated auth when the connection became inactive before mirroring", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.findById.mockResolvedValue(baseConnection())
    mocks.recordAuthSaved.mockRejectedValueOnce(
      new Error("connection inactive"),
    )
    mocks.ensureFreshAuth.mockImplementation(async (ctx) => {
      await ctx.authStore.save({
        authType: "oauth2",
        tokens: { accessToken: "rotated" },
      })
    })

    await expect(
      connectionService.refresh({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).resolves.toMatchObject({ id: "conn-1" })

    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      expect.objectContaining({
        authType: "oauth2",
        tokens: { accessToken: "rotated" },
      }),
      undefined,
      expect.anything(),
    )
  })

  it("does not record refreshed auth when no satellite row matches", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.saveAuthByForeignKey.mockResolvedValue(false)
    mocks.ensureFreshAuth.mockImplementation(async (ctx) => {
      await ctx.authStore.save({ authType: "none" })
    })

    await expect(
      connectionService.refresh({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("auth persistence did not match a satellite row")

    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
  })

  it("authStore.markOffline records every terminal provider error as a refresh failure", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.findById.mockResolvedValue(baseConnection())
    mocks.ensureFreshAuth.mockImplementation(async (ctx) => {
      await ctx.authStore.markOffline(new Error("provider revoked token"))
    })
    await connectionService.refresh({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    // The authStore's load is not called here, so the attempted auth is the
    // one `refresh` read first: the stored auth is unchanged and it applies.
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "auth.revoked",
        ownerId: "owner-1",
      }),
    )
    expect(mocks.transition).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: "refresh.transient_failure" }),
    )
  })
})

describe("ConnectionService.verify", () => {
  it("transitions to verify.ok on a healthy check", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.verify.mockResolvedValue({ ok: true })
    await connectionService.verify({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "verify.ok",
      ownerId: "owner-1",
    })
  })

  it("returns a client error when a built-in connection has no auth store", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ provider: "chatbotx" }),
    )

    await expect(
      connectionService.verify({
        connectionId: "conn-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({
      code: "connectionNotConfigured",
      httpStatusCode: 400,
    })
  })

  it("marks unhealthy with token_revoked when the health check reports a revoked auth", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.verify.mockResolvedValue({
      ok: false,
      revoked: true,
      error: "expired",
    })
    await connectionService.verify({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "auth.revoked",
        reason: "token_revoked",
        ownerId: "owner-1",
      }),
    )
  })

  it("transitions to verify.failed_non_auth for a non-auth health failure", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.verify.mockResolvedValue({
      ok: false,
      revoked: false,
      error: "rate_limited",
    })
    await connectionService.verify({
      connectionId: "conn-1",
      workspaceId: "ws-1",
    })
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "verify.failed_non_auth",
      reason: "verify_failed",
      ownerId: "owner-1",
    })
  })
})

describe("ConnectionService.connectFromCredentials", () => {
  beforeEach(() => {
    mockAdapter.provider.kind = "integration"
  })
  it("throws connectionWrongStrategy when the provider strategy is not credential-based", async () => {
    mockAdapter.provider.strategy = "oauth_redirect" as never
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toMatchObject({ code: "connectionWrongStrategy" })
    mockAdapter.provider.strategy = "api_key"
  })

  it("throws a field-scoped validation error when a required config field is missing", async () => {
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: {},
      }),
    ).rejects.toMatchObject({ code: "validation", field: "apiKey" })
    expect(mocks.fromCredentials).not.toHaveBeenCalled()
  })

  it("throws connectionCredentialsRejected when fromCredentials rejects the config", async () => {
    mocks.fromCredentials.mockRejectedValue(
      new ConnectionProviderRejectedError("Invalid API key"),
    )
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-bad" },
      }),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })
  })

  it("maps an SDK 4xx provider error to credential rejection", async () => {
    mocks.fromCredentials.mockRejectedValue(
      new SdkException("Invalid bot token", "invalid_token", 400),
    )

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "telegram",
        config: { apiKey: "sk-bad" },
      }),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })
  })

  it("maps an SDK 5xx provider error to a retryable gateway failure", async () => {
    mocks.fromCredentials.mockRejectedValue(
      new SdkException("Provider unavailable", "upstream_error", 503),
    )

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "telegram",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
      httpStatusCode: 502,
    })
  })

  it("throws connectionAlreadyConnected when an active connection already exists for this provider", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-1",
      status: "connected",
    })
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toMatchObject({ code: "connectionAlreadyConnected" })
    expect(mocks.insertRow).not.toHaveBeenCalled()
  })

  it("allowUpdate: true replaces an already-connected provider's config in place instead of throwing", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "connected",
    })

    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-new" },
      allowUpdate: true,
    })

    expect(mocks.insertRow).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "conn-existing" }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-existing",
      event: "connect.completed",
      ownerId: undefined,
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(result.id).toBe("conn-existing")
  })

  it("maps a duplicate-constraint insert failure to connectionAlreadyConnected", async () => {
    mocks.insertRow.mockRejectedValue(new Error("unique violation"))
    mocks.isUniqueViolationError.mockReturnValue(true)
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toMatchObject({ code: "connectionAlreadyConnected" })
  })

  it("inserts a fresh Connection as disconnected then transitions it to connected inside one transaction", async () => {
    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
      actorUserId: "user-1",
    })

    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1" }),
      "tx",
    )
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        provider: "claude",
        sourceId: "workspace",
        integrationId: "int-1",
        status: "disconnected",
        statusReason: "manual",
        disconnectedAt: expect.any(Date),
        createdBy: "user-1",
      }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-new",
      event: "connect.completed",
      ownerId: undefined,
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(result.id).toBe("conn-new")
  })

  it("releases a consumed quota reservation when the connection transaction rolls back", async () => {
    mockAdapter.provider.kind = "channel"
    mocks.transition.mockImplementationOnce((input) => {
      Object.assign(input.quotaConsumption as object, {
        consumed: true,
        workspaceId: "ws-1",
        workspaceUsageIncremented: true,
      })
      return { id: input.connectionId, status: "connected" }
    })
    mocks.transaction.mockImplementationOnce(async (fn) => {
      await fn("tx")
      throw new Error("transaction commit failed")
    })

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "telegram",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toThrow("transaction commit failed")

    expect(mocks.compensateQuotaConsumption).toHaveBeenCalledWith({
      ownerId: "owner-1",
      workspaceId: "ws-1",
      workspaceUsageIncremented: true,
    })
  })

  it("subscribes the provider webhook after a successful connect", async () => {
    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.subscribe).toHaveBeenCalledWith({
      auth: { authType: "secretText", secretText: "sk-live" },
    })
  })

  it("degrades the connection when the post-connect webhook subscribe fails, without failing the connect itself", async () => {
    mockAdapter.provider.kind = "channel"
    mocks.subscribe.mockRejectedValueOnce(new Error("webhook endpoint down"))

    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "telegram",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-new",
      event: "connect.completed",
      ownerId: "owner-1",
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-new",
      event: "verify.failed_non_auth",
      reason: "verify_failed",
      ownerId: "owner-1",
    })
    expect(result).toBeDefined()
  })

  it("rethrows when both the webhook subscribe and the degrade transition fail, instead of silently returning a stale connected row", async () => {
    mockAdapter.provider.kind = "channel"
    mocks.subscribe.mockRejectedValueOnce(new Error("webhook endpoint down"))
    mocks.transition
      .mockImplementationOnce(async (input) => ({
        id: input.connectionId,
        status: "connected",
      }))
      .mockRejectedValueOnce(new Error("degradation transition unavailable"))

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "telegram",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toThrow("degradation transition unavailable")

    expect(mocks.transition).toHaveBeenLastCalledWith({
      connectionId: "conn-new",
      event: "verify.failed_non_auth",
      reason: "verify_failed",
      ownerId: "owner-1",
    })
  })

  it("passes config fields the store's configColumns allow-list permits through to the satellite insert", async () => {
    mockAdapter.store.configColumns = ["model", "temperature"]

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live", model: "claude-3", temperature: 0.7 },
    })

    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { model: "claude-3", temperature: 0.7 },
      }),
      "tx",
    )

    mockAdapter.store.configColumns = undefined
  })
  it("persists the normalized baseURL returned by credential validation", async () => {
    mockAdapter.store.configColumns = ["baseURL"]
    mocks.fromCredentials.mockResolvedValueOnce({
      authType: "secretText",
      secretText: "sk-live",
      baseURL: "https://provider.example.com/v1/",
    })

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: {
        apiKey: "sk-live",
        baseURL: " https://provider.example.com/v1 ",
      },
    })

    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { baseURL: "https://provider.example.com/v1/" },
      }),
      "tx",
    )

    mockAdapter.store.configColumns = undefined
  })

  it("rejects a config field outside the store's configColumns allow-list instead of passing it to the satellite insert", async () => {
    mockAdapter.store.configColumns = ["model"]

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live", temperature: 0.7 },
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(mocks.insertRow).not.toHaveBeenCalled()

    mockAdapter.store.configColumns = undefined
  })

  it("rejects a config payload that attempts to override a system column (workspaceId) instead of silently stripping or applying it", async () => {
    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live", workspaceId: "other-workspace" },
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(mocks.insertRow).not.toHaveBeenCalled()
  })

  it("does not resolve an ownerId for a kind:integration provider", async () => {
    mockAdapter.provider.kind = "integration"
    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })
    expect(mocks.findOwnerUserIdByWorkspaceId).not.toHaveBeenCalled()
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: undefined }),
    )
  })

  it("revives a previously disconnected connection instead of inserting a duplicate", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "disconnected",
    })

    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-existing",
        values: expect.objectContaining({ integrationId: "int-1" }),
      }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-existing",
      event: "connect.completed",
      ownerId: undefined,
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(result.id).toBe("conn-existing")
  })

  it("revives a keep_row provider's still-live satellite row via saveAuthByForeignKey instead of re-inserting it", async () => {
    mockAdapter.store.onDisconnect = "keep_row"
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "disconnected",
      integrationId: "int-existing",
    })

    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.insertRow).not.toHaveBeenCalled()
    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "int-existing",
      "ws-1",
      expect.objectContaining({ authType: "secretText" }),
      {},
      "tx",
    )
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-existing",
        values: expect.objectContaining({ integrationId: "int-existing" }),
      }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-existing",
      event: "connect.completed",
      ownerId: undefined,
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(result.id).toBe("conn-existing")

    mockAdapter.store.onDisconnect = "delete_row"
  })

  it("falls back to inserting a fresh satellite row when saveAuthByForeignKey matches zero rows: a delete_row provider's stale integrationId used to either 409 or orphan a second Integration row", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "connected",
      integrationId: "int-stale",
    })
    mocks.saveAuthByForeignKey.mockResolvedValueOnce(false)

    const result = await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-new" },
      allowUpdate: true,
    })

    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "int-stale",
      "ws-1",
      expect.objectContaining({ authType: "secretText" }),
      {},
      "tx",
    )
    expect(mocks.insertRow).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-existing",
        values: expect.objectContaining({ integrationId: "int-1" }),
      }),
      "tx",
    )
    expect(result.id).toBe("conn-existing")
  })
})

describe("ConnectionService.startSession", () => {
  it("throws connectionNotOAuth when the provider has no authorizeUrl", async () => {
    mockAdapter.provider.authorizeUrl = undefined as never
    await expect(
      connectionService.startSession({
        workspaceId: "ws-1",
        provider: "messenger",
        purpose: "connect",
        credential: {},
        callbackUrl: "https://app.example.test/integrations/messenger/callback",
      }),
    ).rejects.toMatchObject({ code: "connectionNotOAuth" })
    mockAdapter.provider.authorizeUrl = mocks.authorizeUrl
  })

  it("rejects a reconnect target that does not belong to the session workspace", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)

    await expect(
      connectionService.startSession({
        workspaceId: "ws-1",
        provider: "messenger",
        purpose: "reconnect",
        targetConnectionId: "conn-other-workspace",
        credential: {},
        callbackUrl: "https://app.example.test/integrations/messenger/callback",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.createSession).not.toHaveBeenCalled()
  })

  it("creates a session, builds state as sessionId.nonce, and persists the resulting nextAction", async () => {
    const result = await connectionService.startSession({
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      credential: { clientId: "app-1" },
      callbackUrl: "https://app.example.test/integrations/messenger/callback",
      actorUserId: "user-1",
    })

    expect(mocks.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        provider: "messenger",
        purpose: "connect",
        actorUserId: "user-1",
      }),
    )
    expect(mocks.authorizeUrl).toHaveBeenCalledWith({
      credential: { clientId: "app-1" },
      callbackUrl: "https://app.example.test/integrations/messenger/callback",
      state: expect.stringMatching(SESSION_STATE_PATTERN),
    })
    expect(mocks.submitInput).not.toHaveBeenCalled()
    expect(result.nextAction).toEqual({
      type: "open_url",
      url: "https://provider.example.com/authorize",
    })
  })

  it("mints the workspace and the session inside one transaction when createWorkspace is given instead of workspaceId: a failed/cancelled start must not leave an empty orphan workspace behind", async () => {
    const mockCreateWorkspace = vi.fn((tx: unknown) => {
      expect(tx).toBe("tx")
      return Promise.resolve({ id: "ws-new" })
    })

    const result = await connectionService.startSession({
      createWorkspace: mockCreateWorkspace,
      provider: "messenger",
      purpose: "connect",
      credential: { clientId: "app-1" },
      callbackUrl: "https://app.example.test/integrations/messenger/callback",
      actorUserId: "user-1",
    })

    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mockCreateWorkspace).toHaveBeenCalledWith(
      "tx",
      expect.objectContaining({ consumed: false }),
    )
    expect(mocks.compensateWorkspaceQuota).not.toHaveBeenCalled()
    expect(mocks.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-new",
        provider: "messenger",
        purpose: "connect",
      }),
      "tx",
    )
    expect(result.nextAction).toEqual({
      type: "open_url",
      url: "https://provider.example.com/authorize",
    })
  })

  it("hands the workspace seat back when the session insert fails after createWorkspace already consumed it", async () => {
    const mockCreateWorkspace = vi.fn(
      (_tx: unknown, quotaConsumption: { consumed: boolean }) => {
        Object.assign(quotaConsumption, { consumed: true, userId: "user-1" })
        return Promise.resolve({ id: "ws-new" })
      },
    )
    const sessionError = new Error("pending session cap reached")
    mocks.createSession.mockRejectedValueOnce(sessionError)

    await expect(
      connectionService.startSession({
        createWorkspace: mockCreateWorkspace,
        provider: "messenger",
        purpose: "connect",
        credential: { clientId: "app-1" },
        callbackUrl: "https://app.example.test/integrations/messenger/callback",
        actorUserId: "user-1",
      }),
    ).rejects.toBe(sessionError)

    expect(mocks.compensateWorkspaceQuota).toHaveBeenCalledWith(
      expect.objectContaining({ consumed: true, userId: "user-1" }),
    )
  })

  it("never creates a session when createWorkspace itself fails (the real transaction rolls both back together)", async () => {
    const workspaceError = new Error("workspace quota exhausted")
    const mockCreateWorkspace = vi.fn(() => Promise.reject(workspaceError))

    await expect(
      connectionService.startSession({
        createWorkspace: mockCreateWorkspace,
        provider: "messenger",
        purpose: "connect",
        credential: {},
        callbackUrl: "https://app.example.test/integrations/messenger/callback",
        actorUserId: "user-1",
      }),
    ).rejects.toBe(workspaceError)
    expect(mocks.createSession).not.toHaveBeenCalled()
  })

  it("rejects a reconnect target that belongs to a different workspace even when createWorkspace is supplied instead of workspaceId (authorization bypass regression)", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)
    const mockCreateWorkspace = vi.fn((tx: unknown) => {
      expect(tx).toBe("tx")
      return Promise.resolve({ id: "ws-new" })
    })

    await expect(
      connectionService.startSession({
        createWorkspace: mockCreateWorkspace,
        provider: "messenger",
        purpose: "reconnect",
        targetConnectionId: "conn-other-workspace",
        credential: {},
        callbackUrl: "https://app.example.test/integrations/messenger/callback",
        actorUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.findByIdForWorkspace).toHaveBeenCalledWith({
      id: "conn-other-workspace",
      workspaceId: "ws-new",
    })
    expect(mocks.createSession).not.toHaveBeenCalled()
  })
})

describe("ConnectionService.completeAuthorization", () => {
  it("throws connectionStateMismatch when the nonce does not resolve to the claimed sessionId", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-other",
      status: "pending",
      provider: "messenger",
      workspaceId: "ws-1",
    })
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionStateMismatch" })
  })

  it("throws connectionStateMismatch when the nonce resolves to nothing (forged/expired state)", async () => {
    mocks.findByNonce.mockResolvedValue(undefined)
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "wrong-nonce",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionStateMismatch" })
  })

  it("throws connectSessionExpired when the session is no longer pending", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      status: "completed",
      provider: "messenger",
      workspaceId: "ws-1",
    })
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectSessionExpired" })
  })

  it("fails the session with exchange_failed when exchangeCode rejects the authorization", async () => {
    mocks.exchangeCode.mockRejectedValue(
      new ConnectionProviderRejectedError("bad code"),
    )
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "exchange_failed",
      statuses: ["authorized"],
    })
  })

  it("carries a provider-specific cause (partial consent) from a failed exchange", async () => {
    mocks.exchangeCode.mockRejectedValue(
      new ConnectionProviderRejectedError("scopes", undefined, "scope_missing"),
    )
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({
      code: "connectionCredentialsRejected",
      data: { cause: "scope_missing" },
    })
  })

  it("fails the session when persisting exchanged authorization fails", async () => {
    mocks.storeAuthorization.mockRejectedValueOnce(
      new Error("authorization storage unavailable"),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toThrow("authorization storage unavailable")

    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "internal_error",
      statuses: ["authorized"],
    })
  })

  it("returns a retryable gateway error and releases an exchange claim without failing the session", async () => {
    mocks.exchangeCode.mockRejectedValue(
      Object.assign(new Error("provider unavailable"), {
        response: { status: 503 },
      }),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({
      code: "connectionProviderUnavailable",
      httpStatusCode: 502,
    })
    expect(mocks.releaseAuthorization).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
    })
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  it("preserves the original transaction error when quota compensation fails", async () => {
    mockAdapter.provider.kind = "channel"
    mocks.transition.mockImplementationOnce((input) => {
      Object.assign(input.quotaConsumption as object, {
        consumed: true,
        workspaceId: "ws-1",
        workspaceUsageIncremented: true,
      })
      return { id: input.connectionId, status: "connected" }
    })
    mocks.transaction.mockImplementationOnce(async (fn) => {
      await fn("tx")
      throw new Error("transaction commit failed")
    })
    mocks.compensateQuotaConsumption.mockRejectedValueOnce(
      new Error("compensation unavailable"),
    )

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "telegram",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toThrow("transaction commit failed")
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "connection: quota compensation failed",
    )
  })

  it("does not exchange a duplicate callback after the pending claim is lost", async () => {
    mocks.claimAuthorization.mockRejectedValueOnce(
      Object.assign(new Error("Connect session expired"), {
        code: "connectSessionExpired",
      }),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectSessionExpired" })

    expect(mocks.exchangeCode).not.toHaveBeenCalled()
  })

  it("fails the session with no_candidates when listCandidates returns an empty list", async () => {
    mocks.listCandidates.mockResolvedValue([])
    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionNoCandidates" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "no_candidates",
    })
  })

  it("fails the session with the stored provider_error code and carries a provider-specific cause on the thrown exception", async () => {
    mocks.listCandidates.mockRejectedValue(
      new ConnectionProviderRejectedError(
        "Google rejected the Google Ads developer token",
        undefined,
        "developer_token_not_approved",
      ),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({
      code: "connectionCredentialsRejected",
      data: { cause: "developer_token_not_approved" },
    })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "provider_error",
    })
  })

  it("does not attach a cause for an unrecognised or forged cause value", async () => {
    mocks.listCandidates.mockRejectedValue(
      new ConnectionProviderRejectedError("nope", undefined, "<script>"),
    )

    const failure = await connectionService
      .completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      })
      .catch((error: unknown) => error)

    expect(failure).toMatchObject({ code: "connectionCredentialsRejected" })
    expect((failure as { data?: unknown }).data).toBeUndefined()
  })

  it("keeps encrypted authorization for a retryable candidate listing failure", async () => {
    mocks.listCandidates.mockRejectedValue(
      Object.assign(new Error("provider unavailable"), {
        response: { status: 503 },
      }),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionProviderUnavailable" })
    expect(mocks.storeAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "session-1",
        workspaceId: "ws-1",
        encryptedAuth: expect.anything(),
      }),
    )
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  it("resumes candidate listing from encrypted authorization without re-exchanging the code", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      status: "authorized",
      encryptedAuth: { iv: "iv", ciphertext: "c", keyId: "k" },
    })
    mocks.decryptObject.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok" },
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "unused-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.exchangeCode).not.toHaveBeenCalled()
    expect(mocks.decryptObject).toHaveBeenCalledWith(
      { iv: "iv", ciphertext: "c", keyId: "k" },
      expect.anything(),
      "connect-session:session-1:authorization",
    )
    expect(mocks.attachAuthorization).toHaveBeenCalled()
  })

  it("marks a candidate not selectable when it is already connected in this workspace", async () => {
    mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([
      {
        sourceId: "page-1",
        workspaceId: "ws-1",
        status: "connected",
      },
    ])
    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            id: "page-1",
            selectable: false,
            alreadyConnected: "this_workspace",
          }),
        ],
      }),
    )
  })

  it("marks a candidate not selectable as other_workspace when connected elsewhere", async () => {
    mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([
      {
        sourceId: "page-1",
        workspaceId: "ws-2",
        status: "connected",
      },
    ])
    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            id: "page-1",
            selectable: false,
            alreadyConnected: "other_workspace",
          }),
        ],
      }),
    )
  })

  const completeTiktokAuthorization = async (
    connections: { sourceId: string; workspaceId: string; status: string }[],
  ) => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "tiktok",
      purpose: "connect",
      actorUserId: "user-1",
      status: "pending",
    })
    mocks.storeAuthorization.mockResolvedValueOnce({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "tiktok",
      purpose: "connect",
      actorUserId: "user-1",
      status: "authorized",
    })
    mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue(connections)
    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })
  }

  it("offers a keep_row candidate another workspace has disconnected: the connect releases its leftover row", async () => {
    await completeTiktokAuthorization([
      { sourceId: "page-1", workspaceId: "ws-2", status: "disconnected" },
    ])
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [expect.objectContaining({ id: "page-1", selectable: true })],
      }),
    )
  })

  it.each([
    "needs_reauth",
    "paused",
  ])("marks a keep_row candidate another workspace still holds (%s) as other_workspace (F4)", async (status) => {
    await completeTiktokAuthorization([
      { sourceId: "page-1", workspaceId: "ws-2", status },
    ])
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            id: "page-1",
            selectable: false,
            alreadyConnected: "other_workspace",
          }),
        ],
      }),
    )
  })

  it("reports other_workspace when this workspace's own row is disconnected but another still holds the account", async () => {
    await completeTiktokAuthorization([
      { sourceId: "page-1", workspaceId: "ws-1", status: "disconnected" },
      { sourceId: "page-1", workspaceId: "ws-2", status: "needs_reauth" },
    ])
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            id: "page-1",
            selectable: false,
            alreadyConnected: "other_workspace",
          }),
        ],
      }),
    )
  })

  it("encrypts the exchanged auth and attaches selectable targets on success", async () => {
    const result = await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.encryptObject).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          sourceId: "page-1",
          displayName: "Page One",
        }),
      ],
      "connect-session:session-1",
    )
    expect(mocks.attachAuthorization).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      encryptedAuth: { iv: "iv", ciphertext: "c", keyId: "k" },
      targets: [
        expect.objectContaining({
          id: "page-1",
          name: "Page One",
          selectable: true,
        }),
      ],
    })
    expect(result.status).toBe("awaiting_selection")
  })

  it("maps an unavailable candidate to a disabled, non-selectable target and stores only selectable candidates", async () => {
    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
      {
        sourceId: "page-2",
        displayName: "Page Two",
        unavailableReason: "insufficientPermissions",
      },
      {
        sourceId: "page-3",
        displayName: "Page Three",
        unavailableReason: "missingAccessToken",
      },
    ])

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({ id: "page-1", selectable: true }),
          expect.objectContaining({
            id: "page-2",
            selectable: false,
            disabledReason: "insufficientPermissions",
          }),
          expect.objectContaining({
            id: "page-3",
            selectable: false,
            disabledReason: "missingAccessToken",
          }),
        ],
      }),
    )
    expect(mocks.encryptObject).toHaveBeenCalledWith(
      [expect.objectContaining({ sourceId: "page-1" })],
      "connect-session:session-1",
    )
  })

  it("lands on awaiting_selection with an empty encrypted list when every candidate is unavailable", async () => {
    mocks.listCandidates.mockResolvedValue([
      {
        sourceId: "page-1",
        displayName: "Page One",
        unavailableReason: "insufficientPermissions",
      },
    ])

    const result = await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.failSession).not.toHaveBeenCalled()
    expect(mocks.encryptObject).toHaveBeenCalledWith(
      [],
      "connect-session:session-1",
    )
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({
            id: "page-1",
            selectable: false,
            disabledReason: "insufficientPermissions",
          }),
        ],
      }),
    )
    expect(result.status).toBe("awaiting_selection")
  })

  it("reports already connected ahead of an unavailable reason and drops its auth", async () => {
    mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([
      { sourceId: "page-1", workspaceId: "ws-1", status: "connected" },
    ])
    mocks.listCandidates.mockResolvedValue([
      {
        sourceId: "page-1",
        displayName: "Page One",
        unavailableReason: "insufficientPermissions",
      },
    ])

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    const [{ targets }] = mocks.attachAuthorization.mock.calls[0] as [
      { targets: Record<string, unknown>[] },
    ]
    expect(targets).toEqual([
      expect.objectContaining({
        id: "page-1",
        selectable: false,
        alreadyConnected: "this_workspace",
      }),
    ])
    expect(targets[0]).not.toHaveProperty("disabledReason")
    expect(mocks.encryptObject).toHaveBeenCalledWith(
      [],
      "connect-session:session-1",
    )
  })

  it("falls back to describe() when the provider has no listCandidates", async () => {
    mockAdapter.provider.listCandidates = undefined as never
    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })
    expect(mocks.attachAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        targets: [
          expect.objectContaining({ id: "workspace", name: "Test Provider" }),
        ],
      }),
    )
    mockAdapter.provider.listCandidates = mocks.listCandidates
  })
})

describe("ConnectionService.reconnect", () => {
  it("throws notFound when the connection does not belong to the workspace", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)
    await expect(
      connectionService.reconnect({
        connectionId: "conn-1",
        workspaceId: "ws-1",
        credential: {},
        callbackUrl: "https://app.example.test/callback",
      }),
    ).rejects.toThrow("Connection not found")
  })

  it("starts a session with purpose reconnect and targetConnectionId set to the existing connection", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    await connectionService.reconnect({
      connectionId: "conn-1",
      workspaceId: "ws-1",
      credential: { clientId: "app-1" },
      callbackUrl: "https://app.example.test/callback",
      actorUserId: "user-1",
    })
    expect(mocks.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        provider: "messenger",
        purpose: "reconnect",
        targetConnectionId: "conn-1",
        actorUserId: "user-1",
      }),
    )
  })
})

describe("ConnectionService.completeAuthorization (reconnect path)", () => {
  const reconnectSession = {
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    purpose: "reconnect",
    actorUserId: "user-1",
    targetConnectionId: "conn-1",
    status: "pending",
  }

  const linkReconnect = async () => {
    mocks.findByNonce.mockResolvedValue({
      ...reconnectSession,
      connectLinkId: "link-1",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok" },
    })
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    return await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })
  }

  it("rechecks a link reconnect's issuer in the saving transaction, before the new auth is written", async () => {
    await linkReconnect()

    expect(mocks.assertIssuerLive).toHaveBeenCalledWith({
      id: "link-1",
      tx: "tx",
      policy: { supportConsentRequired: true },
    })
    // The policy is read before the transaction opens.
    expect(mocks.resolveIssuerPolicy.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.assertIssuerLive.mock.invocationCallOrder[0],
    )
    expect(mocks.assertIssuerLive.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveAuthByForeignKey.mock.invocationCallOrder[0],
    )
  })

  it("saves nothing when the link's issuer no longer stands", async () => {
    mocks.assertIssuerLive.mockRejectedValueOnce(
      new Error("connectLinkUnavailable"),
    )

    await expect(linkReconnect()).rejects.toThrow("connectLinkUnavailable")

    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.completeReconnect).not.toHaveBeenCalled()
  })

  it("does not look at any link for a reconnect that did not come from one", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok" },
    })
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.assertIssuerLive).not.toHaveBeenCalled()
  })

  it("verifies identity, saves auth, and revives the connection via connect.completed (not auth.saved)", async () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z")
    mocks.findByNonce.mockResolvedValue({ ...reconnectSession, createdAt })
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok", expiresAt: "2030-01-01T00:00:00.000Z" },
    })
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    const result = await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ startedAt: createdAt }),
    )
    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      expect.objectContaining({ authType: "oauth2" }),
      {},
      "tx",
    )
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-1",
        values: expect.objectContaining({
          authExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
          lastError: null,
        }),
      }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      connectionId: "conn-1",
      event: "connect.completed",
      ownerId: "owner-1",
      tx: "tx",
      quotaConsumption: expect.anything(),
    })
    expect(mocks.recordAuthSaved).not.toHaveBeenCalled()
    expect(mocks.completeReconnect).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      tx: "tx",
      result: {
        targetId: "page-1",
        status: "connected",
        connectionId: "conn-1",
      },
    })
    expect(result.status).toBe("completed")
  })

  describe("lock order", () => {
    // Without a write guard (most providers) only the store's flag locks.
    beforeEach(() => {
      Object.assign(mockAdapter, { authWriteGuard: undefined })
      Object.assign(mockAdapter.provider, { isManualTokenAuth: undefined })
    })
    afterEach(() => {
      mockAdapter.authWriteGuard = mocks.authWriteGuard
      mockAdapter.provider.isManualTokenAuth = mocks.isManualTokenAuth
      Reflect.deleteProperty(mockAdapter.store, "locksConnectionFirst")
    })

    const completeReconnect = async () => {
      mocks.findByNonce.mockResolvedValue(reconnectSession)
      mocks.findByIdForWorkspace.mockResolvedValue(
        baseConnection({ sourceId: "page-1" }),
      )
      mocks.exchangeCode.mockResolvedValue({ authType: "none" })
      mockAdapter.provider.describe = () => ({
        sourceId: "page-1",
        displayName: "Page One",
      })
      await connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      })
    }

    it("locks the Connection row before the satellite write when the store asks for it", async () => {
      Object.assign(mockAdapter.store, { locksConnectionFirst: true })

      await completeReconnect()

      expect(mocks.lockConnection).toHaveBeenCalledWith({ id: "conn-1" }, "tx")
      expect(mocks.lockConnection.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.saveAuthByForeignKey.mock.invocationCallOrder[0],
      )
    })

    it("takes no lock for any other store", async () => {
      await completeReconnect()

      expect(mocks.saveAuthByForeignKey).toHaveBeenCalled()
      expect(mocks.lockConnection).not.toHaveBeenCalled()
    })
  })

  it("refreshes provider-derived config on reconnect via candidateToConfig", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok" },
    })
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    const providerWithConfig =
      mockAdapter.provider as typeof mockAdapter.provider & {
        candidateToConfig?: (auth: unknown) => Record<string, unknown>
      }
    providerWithConfig.candidateToConfig = () => ({ loginCustomerId: "999" })

    try {
      await connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      })
    } finally {
      providerWithConfig.candidateToConfig = undefined
    }

    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      expect.objectContaining({ authType: "oauth2" }),
      { loginCustomerId: "999" },
      "tx",
    )
  })

  it("fails the authorized session when reconnect rollback compensation fails", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    mocks.transition.mockImplementationOnce((input) => {
      const quotaConsumption = input.quotaConsumption as {
        consumed: boolean
        workspaceId?: string
        workspaceUsageIncremented: boolean
      }
      quotaConsumption.consumed = true
      quotaConsumption.workspaceId = "ws-1"
      quotaConsumption.workspaceUsageIncremented = true
      throw new Error("transition failed")
    })
    mocks.compensateQuotaConsumption.mockRejectedValueOnce(
      new Error("compensation failed"),
    )

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toThrow("transition failed")

    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "internal_error",
      statuses: ["authorized"],
    })
  })

  it("falls back to inserting a fresh satellite row when the delete_row channel's satellite is already gone: used to silently no-op the update, then still report connect.completed with no auth persisted", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue({
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "tok", expiresAt: "2030-01-01T00:00:00.000Z" },
    })
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    mocks.saveAuthByForeignKey.mockResolvedValueOnce(false)

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", inboxId: "inbox-1" }),
      "tx",
    )
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-1",
        values: expect.objectContaining({ lastError: null }),
      }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "connect.completed",
      }),
    )

    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("throws connectionIdentityMismatch and fails the session when the re-granted account differs", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mockAdapter.provider.describe = () => ({
      sourceId: "page-2",
      displayName: "A Different Page",
    })

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionIdentityMismatch" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "provider_denied",
      statuses: ["authorized"],
    })
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()

    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("throws notFound and fails the session when the target connection no longer exists", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(undefined)

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "internal_error",
    })
  })

  it("never resolves an ownerId for a kind:integration connection being reconnected", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({
        sourceId: "page-1",
        kind: "integration",
        inboxId: null,
        integrationId: "int-1",
      }),
    )
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.findOwnerUserIdByWorkspaceId).not.toHaveBeenCalled()
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: undefined }),
    )

    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("throws connectionAlreadyConnected instead of rebinding a legacy sourceId onto another workspace's already-connected row", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "legacy:conn-1" }),
    )
    mockAdapter.provider.listCandidates = undefined as never
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-other",
      status: "connected",
    })

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionAlreadyConnected" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "provider_denied",
      statuses: ["authorized"],
    })
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()

    mockAdapter.provider.listCandidates = mocks.listCandidates
    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("accepts the legacy sourceId rebind onto its OWN row via describe() when the provider has no listCandidates", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "legacy:conn-1" }),
    )
    mockAdapter.provider.listCandidates = undefined as never
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-1",
      status: "connected",
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-1",
        values: expect.objectContaining({ sourceId: "page-1" }),
      }),
      "tx",
    )

    mockAdapter.provider.listCandidates = mocks.listCandidates
    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("accepts the legacy sourceId rebind when the multi-account provider's listCandidates returns exactly one candidate", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "legacy:conn-1" }),
    )
    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
    ])
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-1",
      status: "connected",
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conn-1",
        values: expect.objectContaining({ sourceId: "page-1" }),
      }),
      "tx",
    )

    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("rejects a reconnect whose only matching account is unavailable", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.listCandidates.mockResolvedValue([
      {
        sourceId: "page-1",
        displayName: "Page One",
        unavailableReason: "insufficientPermissions",
      },
    ])

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionIdentityMismatch" })
    expect(mocks.failSession).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      errorCode: "provider_denied",
      statuses: ["authorized"],
    })
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()

    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
    ])
  })

  it("ignores unavailable accounts when counting a legacy sourceId's single candidate", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "legacy:conn-1" }),
    )
    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
      {
        sourceId: "page-2",
        displayName: "Page Two",
        unavailableReason: "missingAccessToken",
      },
    ])
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    await connectionService.completeAuthorization({
      sessionId: "session-1",
      nonce: "nonce-abc",
      code: "auth-code",
      callbackUrl: "https://app.example.test/callback",
      credential: {},
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({ sourceId: "page-1" }),
      }),
      "tx",
    )

    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
    ])
    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("rejects a legacy sourceId rebind when the multi-account provider's listCandidates returns more than one candidate (ambiguous)", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "legacy:conn-1" }),
    )
    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
      { sourceId: "page-2", displayName: "Page Two" },
    ])

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionIdentityMismatch" })
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()

    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
    ])
  })
})

describe("ConnectionService.connectTargets", () => {
  const awaitingSession = {
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    status: "awaiting_selection",
    encryptedAuth: { iv: "iv", ciphertext: "c", keyId: "k" },
    targets: [
      { id: "page-1", name: "Page One", selectable: true },
      {
        id: "page-2",
        name: "Page Two",
        selectable: false,
        alreadyConnected: "other_workspace",
      },
    ],
  }

  beforeEach(() => {
    mocks.findSessionByIdForWorkspace.mockResolvedValue(awaitingSession)
    mocks.decryptObject.mockResolvedValue([
      {
        sourceId: "page-1",
        displayName: "Page One",
        auth: { authType: "none" },
      },
      {
        sourceId: "page-2",
        displayName: "Page Two",
        auth: { authType: "none" },
      },
    ])
    mocks.claimTarget.mockResolvedValue(true)
    mocks.recordResults.mockImplementation(async (input) => ({
      ...awaitingSession,
      status: "completed",
      results: input.results,
      resultConnectionIds: input.resultConnectionIds,
    }))
    // Real `describe()` derives the descriptor from `auth`, not from the
    // candidate's own redacted `sourceId`/`displayName` — the shared
    // `mockAdapter` default ignores its input, so tests that need a
    // specific descriptor stand one up per candidate here.
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })
  })

  afterEach(() => {
    mockAdapter.provider.describe = () => ({
      sourceId: "workspace",
      displayName: "Test Provider",
    })
  })

  it("throws connectSessionExpired when the session is not awaiting_selection", async () => {
    mocks.findSessionByIdForWorkspace.mockResolvedValue({
      ...awaitingSession,
      status: "pending",
    })
    await expect(
      connectionService.connectTargets({
        sessionId: "session-1",
        workspaceId: "ws-1",
        targetIds: ["page-1"],
      }),
    ).rejects.toMatchObject({ code: "connectSessionExpired" })
  })

  it("preserves the original flow error when recording results fails", async () => {
    mocks.claimTarget.mockRejectedValueOnce(new Error("claim failed"))
    mocks.recordResults.mockRejectedValueOnce(new Error("result write failed"))

    await expect(
      connectionService.connectTargets({
        sessionId: "session-1",
        workspaceId: "ws-1",
        targetIds: ["page-1"],
      }),
    ).rejects.toThrow("claim failed")

    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({ message: "result write failed" }),
        sessionId: "session-1",
        connectionIds: [],
      },
      "connectTargets: failed to record collected results",
    )
  })

  it("logs only the violated constraint, never the error carrying the auth", async () => {
    const loggable = new Error("Database error (23505 Connection_inboxId_key)")
    mocks.toLoggableDatabaseError.mockReturnValueOnce(loggable)
    // A Drizzle query error repeats the bound values, auth included.
    const violation = new Error('params: {"accessToken":"secret-token"}', {
      cause: { code: "23505", constraint: "Connection_inboxId_key" },
    })
    mocks.insertRow.mockRejectedValueOnce(violation)
    // A constraint no store declares (e.g. `Connection_inboxId_key`).
    mocks.isUniqueViolationError.mockImplementation(
      (err?: unknown, constraint?: string) =>
        err === violation && constraint === undefined,
    )

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(result.outcomes).toEqual([
      expect.objectContaining({ status: "duplicated" }),
    ])
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        err: loggable,
        provider: "messenger",
        workspaceId: "ws-1",
      },
      "connectTargets: unique violation reported as already connected",
    )
    expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain(
      "secret-token",
    )
  })

  it("connects a selectable target: creates the inbox with skipQuota, inserts the Connection, and reports connected", async () => {
    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(mocks.claimTarget).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      targetId: "page-1",
      ownerToken: expect.any(String),
    })
    expect(mocks.inboxCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspaceId: "ws-1",
          channel: "messenger",
          sourceId: "page-1",
        }),
        ownerId: "owner-1",
        skipQuota: true,
      }),
    )
    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-new" }),
      "tx",
    )
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "connect.completed",
        ownerId: "owner-1",
      }),
    )
    expect(result.outcomes).toEqual([
      { targetId: "page-1", status: "connected", connectionId: "conn-new" },
    ])
    expect(result.connections).toHaveLength(1)
    expect(mocks.recordResults).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      results: result.outcomes,
      resultConnectionIds: ["conn-new"],
    })
  })

  it("reports an in-progress target without taking over its live claim", async () => {
    mocks.claimTarget.mockResolvedValue(false)

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(mocks.releaseTarget).not.toHaveBeenCalled()
    expect(result.outcomes).toEqual([
      { targetId: "page-1", status: "failed", reason: "inProgress" },
    ])
  })

  it("subscribes the provider webhook for the newly connected target", async () => {
    await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(mocks.subscribe).toHaveBeenCalledWith({
      auth: { authType: "none" },
    })
  })

  it("maps a non-selectable already-connected target to duplicated without claiming it", async () => {
    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-2"],
    })
    expect(mocks.claimTarget).not.toHaveBeenCalled()
    expect(result.outcomes).toEqual([
      { targetId: "page-2", status: "duplicated", reason: "alreadyConnected" },
    ])
  })

  it("records an active connection as duplicated when its claim is already held", async () => {
    mocks.claimTarget.mockResolvedValue(false)
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "connected",
    })

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(mocks.insertRow).not.toHaveBeenCalled()
    expect(mocks.releaseTarget).not.toHaveBeenCalled()
    expect(result.outcomes).toEqual([
      {
        targetId: "page-1",
        status: "duplicated",
        reason: "alreadyConnected",
      },
    ])
  })

  it("maps a channelLimitReached failure from connectCandidate to a limitReached outcome and releases the claim (regression: a claimed target was never released on failure, so a retry always saw duplicated)", async () => {
    mocks.findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
    mocks.inboxCreate.mockRejectedValue(channelLimitReachedException())
    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })
    expect(result.outcomes).toEqual([
      { targetId: "page-1", status: "limitReached", reason: "workspaceLimit" },
    ])
    expect(result.connections).toHaveLength(0)
    expect(mocks.releaseTarget).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      targetId: "page-1",
      ownerToken: expect.any(String),
    })
  })

  it("reports internal connect failures separately from provider rejections and releases the claim", async () => {
    mocks.inboxCreate.mockRejectedValue(new Error("database write failed"))

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(result.outcomes).toEqual([
      {
        targetId: "page-1",
        status: "failed",
        reason: "internalError",
        detail: "Connect failed",
      },
    ])
    expect(mocks.releaseTarget).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      targetId: "page-1",
      ownerToken: expect.any(String),
    })
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({ message: "database write failed" }),
        targetId: "page-1",
        provider: "messenger",
      },
      "connectTargets: candidate connect failed internally",
    )
  })
  it("reports explicit provider rejections without classifying them as internal errors", async () => {
    mocks.inboxCreate.mockRejectedValue(
      new ConnectionProviderRejectedError("provider denied"),
    )

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(result.outcomes).toEqual([
      {
        targetId: "page-1",
        status: "failed",
        reason: "providerRejected",
        detail: "provider denied",
      },
    ])
  })

  it("releases the claim after a successful connect so a deleted target can reconnect in the same session (regression: the lease blocked it with inProgress for five minutes)", async () => {
    mocks.inboxCreate.mockResolvedValue({
      inbox: { id: "inbox-new" },
      wasCreated: true,
    })
    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })
    const claimToken = mocks.claimTarget.mock.calls[0]?.[0]?.ownerToken
    expect(mocks.releaseTarget).toHaveBeenCalledWith({
      id: "session-1",
      workspaceId: "ws-1",
      targetId: "page-1",
      ownerToken: claimToken,
    })
    expect(result.outcomes).toEqual([
      { targetId: "page-1", status: "connected", connectionId: "conn-new" },
    ])
  })

  it("keeps a connected outcome when releasing the claim fails", async () => {
    mocks.releaseTarget.mockRejectedValueOnce(new Error("release failed"))

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(result.outcomes).toEqual([
      { targetId: "page-1", status: "connected", connectionId: "conn-new" },
    ])
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({ message: "release failed" }),
        targetId: "page-1",
        provider: "messenger",
      },
      "connectTargets: failed to release a target claim after a connect attempt",
    )
  })

  it("maps an unrecognized targetId to a failed/unknown outcome", async () => {
    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["ghost-page"],
    })
    expect(result.outcomes).toEqual([
      { targetId: "ghost-page", status: "failed", reason: "unknown" },
    ])
  })

  it("revives a keep_row provider's still-live satellite row instead of re-inserting it", async () => {
    mockAdapter.store.onDisconnect = "keep_row"
    mocks.inboxCreate.mockResolvedValue({
      inbox: { id: "inbox-new" },
      wasCreated: true,
    })
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "disconnected",
      inboxId: "inbox-existing",
    })

    const result = await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
    })

    expect(mocks.insertRow).not.toHaveBeenCalled()
    expect(mocks.saveAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-existing",
      "ws-1",
      { authType: "none" },
      {},
      "tx",
    )
    expect(result.outcomes).toEqual([
      {
        targetId: "page-1",
        status: "connected",
        connectionId: "conn-existing",
      },
    ])

    mockAdapter.store.onDisconnect = "delete_row"
  })

  it("sets Connection.createdBy to null for a token-initiated connect (no actorUserId) (T7)", async () => {
    await connectionService.connectTargets({
      sessionId: "session-1",
      workspaceId: "ws-1",
      targetIds: ["page-1"],
      // No `actorUserId` — the shape a public-API-token-authenticated
      // `POST /v1/connect-sessions/{id}/targets` call always uses (the
      // route never resolves/forwards one), matching `ConnectSession`'s
      // own "token-actor session's Connection rows are created with
      // createdBy = null" convention.
    })

    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: null }),
      "tx",
    )
  })
})

describe("connection authorization capture", () => {
  const exchangedAuth = {
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "tok" },
  }
  const completeInput = {
    sessionId: "session-1",
    nonce: "nonce-abc",
    code: "auth-code",
    callbackUrl: "https://app.example.test/callback",
    credential: {},
    verifiedActor: false,
  }
  const orderOf = (fn: { mock: { invocationCallOrder: number[] } }) =>
    fn.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY

  it("records the listing once, with counts, before the candidates are attached", async () => {
    mocks.listCandidates.mockResolvedValue([
      { sourceId: "page-1", displayName: "Page One" },
      {
        sourceId: "page-2",
        displayName: "Page Two",
        unavailableReason: "insufficientPermissions",
      },
      {
        sourceId: "page-3",
        displayName: "Page Three",
        unavailableReason: "missingAccessToken",
      },
    ])

    const result = await connectionService.completeAuthorization(completeInput)

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "messenger",
      auth: exchangedAuth,
      phase: "candidateListingSucceeded",
      workspaceId: "ws-1",
      purpose: "connect",
      connectSessionId: "session-1",
      candidateCount: 3,
      unavailableCandidateCount: 2,
      connectSessionErrorCode: null,
      verifiedActor: false,
    })
    // The flow carries on to selection with the capture in place.
    expect(result.status).toBe("awaiting_selection")
    expect(orderOf(mocks.recordAuthorization)).toBeLessThan(
      orderOf(mocks.attachAuthorization),
    )
  })

  it("records a zero-candidate listing as a failure before the session is failed", async () => {
    mocks.listCandidates.mockResolvedValue([])

    await expect(
      connectionService.completeAuthorization(completeInput),
    ).rejects.toMatchObject({ code: "connectionNoCandidates" })

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "candidateListingFailed",
        candidateCount: 0,
        unavailableCandidateCount: 0,
        connectSessionErrorCode: "no_candidates",
      }),
    )
    expect(orderOf(mocks.recordAuthorization)).toBeLessThan(
      orderOf(mocks.failSession),
    )
  })

  it("records a provider listing error before the session is failed", async () => {
    mocks.listCandidates.mockRejectedValue(
      new ConnectionProviderRejectedError("denied"),
    )

    await expect(
      connectionService.completeAuthorization(completeInput),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "candidateListingFailed",
        auth: exchangedAuth,
        connectSessionErrorCode: "provider_error",
      }),
    )
    expect(orderOf(mocks.recordAuthorization)).toBeLessThan(
      orderOf(mocks.failSession),
    )
  })

  it("records a retryable listing error without an error code", async () => {
    mocks.listCandidates.mockRejectedValue(
      Object.assign(new Error("provider unavailable"), {
        response: { status: 503 },
      }),
    )

    await expect(
      connectionService.completeAuthorization(completeInput),
    ).rejects.toMatchObject({ code: "connectionProviderUnavailable" })

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "candidateListingFailed",
        connectSessionErrorCode: null,
      }),
    )
  })

  it("passes a null actor through (a workspace API token session)", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      actorUserId: null,
      status: "pending",
    })
    mocks.storeAuthorization.mockImplementation(
      async (input: Record<string, unknown>) => ({
        id: input.id,
        workspaceId: input.workspaceId,
        provider: "messenger",
        purpose: "connect",
        actorUserId: null,
        status: "authorized",
      }),
    )

    await connectionService.completeAuthorization(completeInput)

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null }),
    )
  })

  it("saves the grant as verified when the callback says the actor's own browser finished a browser-bound session", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      actorUserId: "user-1",
      browserBindingHash: "binding-hash",
      status: "pending",
    })

    await connectionService.completeAuthorization({
      ...completeInput,
      verifiedActor: true,
    })

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ verifiedActor: true }),
    )
  })

  it("never saves a grant as verified when the session is not bound to a browser, whatever the caller says", async () => {
    // The default session has no browserBindingHash: anyone holding the dialog
    // URL could have finished it.
    await connectionService.completeAuthorization({
      ...completeInput,
      verifiedActor: true,
    })

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ verifiedActor: false }),
    )
  })

  it.each([
    ["browser-bound", "binding-hash", true],
    ["unbound", undefined, false],
  ])("saves a %s reconnect with verifiedActor %s only when it was bound", async (_label, browserBindingHash, expected) => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "reconnect",
      actorUserId: "user-1",
      targetConnectionId: "conn-1",
      browserBindingHash,
      status: "pending",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    await connectionService.completeAuthorization({
      ...completeInput,
      verifiedActor: true,
    })

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "reconnectValidated",
        verifiedActor: expected,
      }),
    )
  })

  it("never records or verifies a replayed callback, which may come from another person's browser", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      actorUserId: "user-1",
      status: "authorized",
      encryptedAuth: { iv: "iv", ciphertext: "c", keyId: "k" },
    })
    mocks.decryptObject.mockResolvedValue(exchangedAuth)

    // The replaying browser is signed in as the actor, but did not approve it.
    await connectionService.completeAuthorization({
      ...completeInput,
      verifiedActor: true,
    })

    expect(mocks.exchangeCode).not.toHaveBeenCalled()
    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  it("does not record when the code exchange fails", async () => {
    mocks.exchangeCode.mockRejectedValue(
      new ConnectionProviderRejectedError("bad code"),
    )

    await expect(
      connectionService.completeAuthorization(completeInput),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  it("records a validated reconnect once, before the auth is saved", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "reconnect",
      actorUserId: "user-1",
      targetConnectionId: "conn-1",
      status: "pending",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mockAdapter.provider.describe = () => ({
      sourceId: "page-1",
      displayName: "Page One",
    })

    await connectionService.completeAuthorization(completeInput)

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "messenger",
      auth: expect.objectContaining({ authType: "oauth2" }),
      phase: "reconnectValidated",
      workspaceId: "ws-1",
      purpose: "reconnect",
      connectSessionId: "session-1",
      verifiedActor: false,
    })
    expect(orderOf(mocks.recordAuthorization)).toBeLessThan(
      orderOf(mocks.saveAuthByForeignKey),
    )
  })

  it("does not record a reconnect whose identity does not match", async () => {
    mocks.findByNonce.mockResolvedValue({
      id: "session-1",
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "reconnect",
      actorUserId: "user-1",
      targetConnectionId: "conn-1",
      status: "pending",
    })
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-other" }),
    )

    await expect(
      connectionService.completeAuthorization(completeInput),
    ).rejects.toMatchObject({ code: "connectionIdentityMismatch" })

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  it("does not back up the API key of a non-channel credential provider", async () => {
    mockAdapter.provider.kind = "integration"

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
      actorUserId: "user-1",
    })

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  it("records accepted channel credentials once, with the acting user", async () => {
    mockAdapter.provider.kind = "channel"

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
      actorUserId: "user-1",
    })

    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "claude",
      auth: { authType: "secretText", secretText: "sk-live" },
      phase: "credentialsValidated",
      workspaceId: "ws-1",
    })
    expect(orderOf(mocks.recordAuthorization)).toBeGreaterThan(
      orderOf(mocks.fromCredentials),
    )
  })

  it("passes no user through for a credentials connect without an actor", async () => {
    mockAdapter.provider.kind = "channel"

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ userId: undefined }),
    )
  })

  it("does not record rejected credentials", async () => {
    mockAdapter.provider.kind = "channel"
    mocks.fromCredentials.mockRejectedValue(
      new ConnectionProviderRejectedError("Invalid API key"),
    )

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-bad" },
        actorUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "connectionCredentialsRejected" })

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  // The builder's Facebook-SSO reuse route skips the OAuth dialog and calls
  // `listAndAttachCandidates` directly with an auth built from the user's
  // existing login. The route's own test mocks this function, so the capture
  // is asserted here, at the shared flow it goes through.
  it("records an SSO-reuse listing through listAndAttachCandidates, without any code exchange", async () => {
    const ssoAuth = {
      authType: "oauth2",
      clientId: "id",
      clientSecret: "secret",
      redirectUrl: "https://x",
      tokens: { accessToken: "sso-token" },
    }

    await connectionService.listAndAttachCandidates(
      {
        id: "session-1",
        workspaceId: "ws-1",
        provider: "messenger",
        purpose: "connect",
        actorUserId: "user-1",
        status: "pending",
      } as never,
      ssoAuth as never,
      { verifiedActor: true },
    )

    expect(mocks.exchangeCode).not.toHaveBeenCalled()
    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        provider: "messenger",
        auth: ssoAuth,
        phase: "candidateListingSucceeded",
        purpose: "connect",
        candidateCount: 1,
        unavailableCandidateCount: 0,
      }),
    )
  })
})

describe("who approved the saved authorization", () => {
  const session = {
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    purpose: "connect",
    actorUserId: "user-1",
    status: "pending",
  }
  const auth = {
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "token" },
  }

  it.each([
    [{ verifiedActor: true }, true],
    [{ verifiedActor: false }, false],
  ])("listAndAttachCandidates with %j saves verifiedActor %s", async (options, expected) => {
    await connectionService.listAndAttachCandidates(
      session as never,
      auth as never,
      options,
    )

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ verifiedActor: expected }),
    )
  })

  it("a failed listing is saved with the same verdict", async () => {
    mocks.listCandidates.mockRejectedValue(new Error("rejected"))

    await expect(
      connectionService.listAndAttachCandidates(
        session as never,
        auth as never,
        { verifiedActor: true },
      ),
    ).rejects.toBeDefined()

    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "candidateListingFailed",
        verifiedActor: true,
      }),
    )
  })
})

describe("listAndAttachCandidates with recordAuthorization: false", () => {
  const savedGrant = {
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "saved-token" },
  }
  const session = {
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    purpose: "connect",
    actorUserId: "user-1",
    status: "pending",
  }

  it("lists and attaches without re-stamping the saved grant", async () => {
    await connectionService.listAndAttachCandidates(
      session as never,
      savedGrant as never,
      { recordAuthorization: false, verifiedActor: false },
    )

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })

  it("does not re-stamp it when the listing fails either", async () => {
    mocks.listCandidates.mockRejectedValue(new Error("rejected"))

    await expect(
      connectionService.listAndAttachCandidates(
        session as never,
        savedGrant as never,
        { recordAuthorization: false, verifiedActor: false },
      ),
    ).rejects.toBeDefined()

    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })
})

describe("a pasted token is only replaced by pasting a new one", () => {
  const manualStored = { authType: "oauth2", manual: true }
  const loginAuth = {
    authType: "oauth2",
    clientId: "id",
    clientSecret: "secret",
    redirectUrl: "https://x",
    tokens: { accessToken: "tok" },
  }
  const reconnectSession = {
    id: "session-1",
    workspaceId: "ws-1",
    provider: "messenger",
    purpose: "reconnect",
    actorUserId: "user-1",
    targetConnectionId: "conn-1",
    status: "pending",
  }

  it("refuses to start an OAuth reconnect of a Page holding one, and opens no session", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue(baseConnection())
    mocks.loadAuthByForeignKey.mockResolvedValue(manualStored)

    await expect(
      connectionService.reconnect({
        connectionId: "conn-1",
        workspaceId: "ws-1",
        credential: {},
        callbackUrl: "https://app.example.test/callback",
        actorUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })
    expect(mocks.createSession).not.toHaveBeenCalled()
  })

  it("refuses a late OAuth callback of a reconnect opened before the Page was converted: the check runs under the row lock in the write's transaction and nothing is saved", async () => {
    mocks.findByNonce.mockResolvedValue(reconnectSession)
    mocks.findByIdForWorkspace.mockResolvedValue(
      baseConnection({ sourceId: "page-1" }),
    )
    mocks.exchangeCode.mockResolvedValue(loginAuth)
    mocks.loadAuthByForeignKey.mockResolvedValue(manualStored)

    await expect(
      connectionService.completeAuthorization({
        sessionId: "session-1",
        nonce: "nonce-abc",
        code: "auth-code",
        callbackUrl: "https://app.example.test/callback",
        credential: {},
      }),
    ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })

    expect(mocks.loadAuthByForeignKey).toHaveBeenCalledWith(
      "inbox-1",
      "ws-1",
      "tx",
      { lockForUpdate: true },
    )
    expect(mocks.authWriteGuard).not.toHaveBeenCalled()
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  it("refuses an OAuth connect over a recoverable Page holding one, before the satellite write", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "needs_reauth",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    mocks.loadAuthByForeignKey.mockResolvedValue(manualStored)

    await expect(
      connectionService.connectFromCredentials({
        workspaceId: "ws-1",
        provider: "claude",
        config: { apiKey: "sk-live" },
      }),
    ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })

    expect(mocks.authWriteGuard).not.toHaveBeenCalled()
    expect(mocks.saveAuthByForeignKey).not.toHaveBeenCalled()
  })

  it("allows a pasted token over a pasted one", async () => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-existing",
      status: "needs_reauth",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    mocks.loadAuthByForeignKey.mockResolvedValue(manualStored)
    mocks.fromCredentials.mockResolvedValue({
      authType: "oauth2",
      manual: true,
    })

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    expect(mocks.saveAuthByForeignKey).toHaveBeenCalled()
  })

  it("guards a first connect too, with no stored auth to read", async () => {
    mocks.findByProviderSourceId.mockResolvedValue(undefined)

    await connectionService.connectFromCredentials({
      workspaceId: "ws-1",
      provider: "claude",
      config: { apiKey: "sk-live" },
    })

    const guardInput = mocks.authWriteGuard.mock.calls[0]?.[0] as {
      workspaceId: string
      loadStored: () => Promise<unknown>
    }
    expect(guardInput.workspaceId).toBe("ws-1")
    await expect(guardInput.loadStored()).resolves.toBeUndefined()
    expect(mocks.loadAuthByForeignKey).not.toHaveBeenCalled()
  })
})
