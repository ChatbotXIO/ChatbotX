// @vitest-environment node

/** The row's actions behind the real workspace action clients. */

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  /** Why the workspace owner is blocked (an expired trial), or null. */
  denial: null as string | null,
  superAdmin: true,
  auditRecord: vi.fn(),
  cancelPending: vi.fn(),
  disconnect: vi.fn(),
  getForWorkspace: vi.fn(),
  list: vi.fn(),
  redirect: vi.fn(),
  resolveForOwner: vi.fn(),
  setBindingCookie: vi.fn(),
  startConnect: vi.fn(),
  startReconnect: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: {
    getForWorkspace: mocks.getForWorkspace,
    list: mocks.list,
  },
  isPlatformAdmin: vi.fn(),
  isSuperAdmin: vi.fn(),
  isWorkspaceScheduledForDeletion: () => false,
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  resolveWorkspaceAccess: async ({ workspaceId }: { workspaceId: string }) => ({
    workspace: { id: workspaceId, ownerId: "9", tenantId: "1" },
    member: { permissions: { superAdmin: true } },
    isSupportSession: false,
  }),
  workspaceService: {
    findById: async ({ id }: { id: string }) => ({
      id,
      ownerId: "9",
      tenantId: "1",
    }),
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.auditRecord },
  getAuditActor: () => undefined,
  withAuditContext: (_actor: unknown, run: () => unknown) => run(),
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: { cancelPendingByProvider: mocks.cancelPending },
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { disconnect: mocks.disconnect },
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  startConnect: mocks.startConnect,
  startReconnect: mocks.startReconnect,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: async () => ({ id: "5" }),
  isDatabaseError: () => false,
}))
vi.mock("@chatbotx.io/database/repositories/user-columns", () => ({
  userColumnsWithoutSecrets: {},
}))
vi.mock("@chatbotx.io/database/schema", () => ({ userModel: {} }))
vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: async () => ({ workspaceMembers: [] }),
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: async () => "5",
  getCurrentUserAndTargetWorkspace: async () => ({
    targetWorkspaceMember: { permissions: { superAdmin: mocks.superAdmin } },
  }),
}))
vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mocks.setBindingCookie,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "127.0.0.1",
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: () => true,
  resolveRequestTenantId: async () => "1",
}))
vi.mock("@/lib/workspace/authorize-workspace-access", async () => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  return {
    checkWorkspaceOwnerAccess: async () => mocks.denial,
    workspaceAccessDenialException: (reason: string) =>
      new ChatbotXException("Trial expired", reason, 403),
  }
})
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: async () => "owner-1",
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: async () => "Acme CRM",
}))
vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: async () =>
    "https://brand.example.com/space/1/settings/integrations/crm?x=1",
}))
vi.mock("@/env", () => ({
  env: { NEXT_PUBLIC_BUILDER_URL: "https://builder.example.com" },
}))
vi.mock("@/lib/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl")
  const en = (await import("../messages/en.json")).default
  return {
    getTranslations: async () =>
      createTranslator({ locale: "en", messages: en }),
  }
})
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }))

const { connectLeadConnectorAction } = await import(
  "@/features/integration-lead-connector/actions/connect.action"
)
const { reconnectLeadConnectorAction } = await import(
  "@/features/integration-lead-connector/actions/reconnect.action"
)
const { disconnectLeadConnectorAction } = await import(
  "@/features/integration-lead-connector/actions/disconnect.action"
)

type Result = { serverError?: string; data?: unknown } | undefined
/** Calls the action as a client does after binding the workspace id. */
const run = (action: unknown) =>
  (action as (workspaceId: string) => Promise<Result>)("1")

const CONNECTION = {
  id: "77",
  workspaceId: "1",
  provider: "leadConnector",
  status: "connected",
  displayName: "Main account",
  lastError: null as string | null,
}
/** What the shared disconnect returns for this provider. */
const DISCONNECTED = { ...CONNECTION, status: "disconnected", lastError: null }
const RETURN_URL = "https://brand.example.com/space/1/settings/integrations/crm"
const CONSENT_URL = "https://marketplace.example.com/authorize"
const session = {
  id: "500",
  nextAction: { type: "open_url", url: CONSENT_URL },
}
const STARTED = { session, browserBindingSecret: "binding-secret" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.denial = null
  mocks.superAdmin = true
  mocks.list.mockResolvedValue({ data: [CONNECTION], count: 1 })
  // The row is deleted with the integration: there is nothing to read back.
  mocks.getForWorkspace.mockResolvedValue(undefined)
  mocks.resolveForOwner.mockResolvedValue({ config: {} })
  mocks.startConnect.mockResolvedValue(STARTED)
  mocks.startReconnect.mockResolvedValue(STARTED)
  mocks.disconnect.mockResolvedValue(DISCONNECTED)
})

describe("connect", () => {
  test("starts the shared connect flow, returning to the settings row", async () => {
    mocks.list.mockResolvedValue({ data: [], count: 0 })

    await run(connectLeadConnectorAction)

    expect(mocks.startConnect).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "1",
      provider: "leadConnector",
      config: undefined,
      redirectUrl: RETURN_URL,
      ownerId: "owner-1",
      actor: { actorUserId: "5" },
      bindToBrowser: true,
    })
    expect(mocks.setBindingCookie).toHaveBeenCalledExactlyOnceWith(
      session,
      "binding-secret",
    )
    expect(mocks.redirect).toHaveBeenCalledWith(CONSENT_URL)
    expect(mocks.cancelPending).toHaveBeenCalledWith({
      workspaceId: "1",
      provider: "leadConnector",
      actorUserId: "5",
    })
  })

  test("is refused on an expired trial", async () => {
    mocks.denial = "trialExpired"

    const result = await run(connectLeadConnectorAction)

    expect(result?.serverError).toBeTruthy()
    expect(mocks.startConnect).not.toHaveBeenCalled()
  })

  test("without app keys names the integration, never the provider id", async () => {
    mocks.resolveForOwner.mockResolvedValue(null)

    const result = await run(connectLeadConnectorAction)

    expect(result?.serverError).toContain("Acme CRM")
    expect(result?.serverError).not.toContain("leadConnector")
    expect(mocks.startConnect).not.toHaveBeenCalled()
  })
})

describe("reconnect", () => {
  test("reconnects this workspace's connection and returns to the row", async () => {
    await run(reconnectLeadConnectorAction)

    expect(mocks.startReconnect).toHaveBeenCalledExactlyOnceWith({
      connection: CONNECTION,
      workspaceId: "1",
      redirectUrl: RETURN_URL,
      ownerId: "owner-1",
      actor: { actorUserId: "5" },
      bindToBrowser: true,
    })
    expect(mocks.setBindingCookie).toHaveBeenCalledExactlyOnceWith(
      session,
      "binding-secret",
    )
    expect(mocks.redirect).toHaveBeenCalledWith(CONSENT_URL)
  })

  test("is refused on an expired trial", async () => {
    mocks.denial = "trialExpired"

    const result = await run(reconnectLeadConnectorAction)

    expect(result?.serverError).toBeTruthy()
    expect(mocks.startReconnect).not.toHaveBeenCalled()
  })

  test("when the connection is already gone says so in words", async () => {
    mocks.list.mockResolvedValue({ data: [], count: 0 })

    const result = await run(reconnectLeadConnectorAction)

    expect(result?.serverError).toBe("Acme CRM is no longer connected here.")
    expect(mocks.startReconnect).not.toHaveBeenCalled()
  })
})

describe("disconnect", () => {
  test("works on an expired trial, through the shared disconnect, and is audited", async () => {
    mocks.denial = "trialExpired"

    const result = await run(disconnectLeadConnectorAction)

    expect(mocks.disconnect).toHaveBeenCalledExactlyOnceWith({
      connectionId: "77",
      workspaceId: "1",
    })
    expect(result?.data).toEqual({ removalUnconfirmed: false })
    expect(mocks.auditRecord).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "1",
      action: "disconnect",
      detail: "disconnected the Acme CRM integration",
    })
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        provider: "leadConnector",
        status: ["connected", "degraded", "needs_reauth", "paused"],
      }),
    )
  })

  test("needs no app keys", async () => {
    mocks.resolveForOwner.mockResolvedValue(null)

    await run(disconnectLeadConnectorAction)

    expect(mocks.disconnect).toHaveBeenCalled()
  })

  test("succeeds and says the removal is unconfirmed when the provider refused it", async () => {
    mocks.disconnect.mockResolvedValue({
      ...DISCONNECTED,
      lastError: "Provider-side teardown failed",
    })

    const result = await run(disconnectLeadConnectorAction)

    expect(result?.data).toEqual({ removalUnconfirmed: true })
    expect(JSON.stringify(result)).not.toContain("teardown")
    expect(mocks.auditRecord).toHaveBeenCalled()
  })

  test("an error left over from before is not a failed removal", async () => {
    mocks.list.mockResolvedValue({
      data: [{ ...CONNECTION, lastError: "Token was revoked" }],
      count: 1,
    })

    const result = await run(disconnectLeadConnectorAction)

    expect(result?.data).toEqual({ removalUnconfirmed: false })
  })

  test("when the connection is already gone says so in words", async () => {
    mocks.list.mockResolvedValue({ data: [], count: 0 })

    const result = await run(disconnectLeadConnectorAction)

    expect(result?.serverError).toBe("Acme CRM is no longer connected here.")
    expect(mocks.disconnect).not.toHaveBeenCalled()
    expect(mocks.auditRecord).not.toHaveBeenCalled()
  })
})

const ACTIONS = [
  ["connect", connectLeadConnectorAction],
  ["reconnect", reconnectLeadConnectorAction],
  ["disconnect", disconnectLeadConnectorAction],
] as const

describe.each(ACTIONS)("%s needs a workspace super admin", (_name, action) => {
  test("refuses a plain member before anything is read or done", async () => {
    mocks.superAdmin = false

    const result = await run(action)

    expect(result?.serverError).toBeTruthy()
    for (const mock of [
      mocks.list,
      mocks.getForWorkspace,
      mocks.resolveForOwner,
      mocks.cancelPending,
      mocks.startConnect,
      mocks.startReconnect,
      mocks.setBindingCookie,
      mocks.disconnect,
      mocks.auditRecord,
      mocks.redirect,
    ]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })

  test("lets a super admin through", async () => {
    const result = await run(action)

    expect(result?.serverError).toBeUndefined()
  })
})
