import { beforeEach, expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({
  integration: vi.fn(),
  permission: vi.fn(),
  user: vi.fn(),
  owner: vi.fn(),
  credential: vi.fn(),
  workspace: vi.fn(),
  first: vi.fn(),
  access: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  callback: vi.fn(),
  transaction: vi.fn(),
  dispatch: vi.fn(),
  compensate: vi.fn(),
}))
vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND")
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`)
  },
  unstable_rethrow: (err: Error) => {
    if (err.message.startsWith("REDIRECT:")) {
      throw err
    }
  },
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationWhatsappService: { findWorkspaceIntegration: m.integration },
  platformCredentialService: { resolveForOwner: m.credential },
  workspaceService: { findById: m.workspace },
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    create: m.create,
    cancelPendingByProvider: m.cancel,
  },
}))
vi.mock("@chatbotx.io/business/connect-session/first-workspace", () => ({
  withFirstConnectWorkspace: m.transaction,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: m.permission,
}))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: m.user }))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolvePlatformOwnerId: m.owner,
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: m.callback,
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: m.access,
  workspaceAccessDenialException: (reason: string) => new Error(reason),
}))
vi.mock("@/lib/workspace/create-first-workspace", () => ({
  ensureConnectWorkspace: m.first,
  createChannelPath: ({
    workspaceId,
    error,
  }: {
    workspaceId?: string
    error: string
  }) =>
    `/channels/create?${workspaceId ? `workspaceId=${workspaceId}&` : ""}error=${error}`,
}))
vi.mock("@/features/channel-connect/lib/connect-error-code", () => ({
  startFailureErrorCode: (err: { code?: string }) =>
    err?.code ?? "connectFailed",
}))
vi.mock("@/lib/log", () => ({ logger: { error: vi.fn() } }))
vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  getPublicUrlFromRequest: (req: Request) => req.url,
}))

const run = async (query: string) => {
  const { GET } = await import(
    "@/app/(no-sidebar)/channels/create/whatsapp/start/route"
  )
  const { NextRequest } = await import("next/server")
  try {
    await GET(
      new NextRequest(
        `https://app.example/channels/create/whatsapp/start?${query}`,
      ),
    )
  } catch (err) {
    return (err as Error).message
  }
  throw new Error("Expected redirect")
}
beforeEach(() => {
  vi.resetAllMocks()
  m.transaction.mockImplementation(
    async (createWorkspace, runInTransaction) => {
      const tx = { transaction: true }
      const quota = { consumed: false }
      try {
        const workspace = await createWorkspace(tx, quota)
        const result = await runInTransaction(workspace, tx)
        m.dispatch(workspace.id)
        return result
      } catch (err) {
        m.compensate(quota)
        throw err
      }
    },
  )
  m.integration.mockResolvedValue({ isCoexist: true })
  m.user.mockResolvedValue("user")
  m.owner.mockResolvedValue("owner")
  m.credential.mockResolvedValue({
    publicConfig: { clientId: "client", configId: "config", version: "v24.0" },
  })
  m.workspace.mockResolvedValue({ id: "workspace", ownerId: "workspace-owner" })
  m.first.mockResolvedValue({ id: "new-workspace", ownerId: "user" })
  m.callback.mockResolvedValue(
    "https://broker.example/integrations/whatsapp/callback",
  )
  m.create.mockResolvedValue({ session: { id: "session" }, nonce: "nonce" })
})
test("permission denial stops session creation", async () => {
  m.permission.mockRejectedValue(new Error("DENIED"))
  expect(await run("workspaceId=workspace")).toBe("DENIED")
  expect(m.create).not.toHaveBeenCalled()
})
test("requires a signed-in user", async () => {
  m.user.mockResolvedValue(null)
  expect(await run("")).toBe("NOT_FOUND")
  expect(m.create).not.toHaveBeenCalled()
})
test.each([
  "0",
  "1",
])("freezes connectExisting=%s and builds the dialog", async (value) => {
  const result = await run(`workspaceId=workspace&connectExisting=${value}`)
  expect(m.permission).toHaveBeenCalledWith("workspace", "superAdmin")
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "workspace",
      provider: "whatsapp",
      purpose: "connect",
      actorUserId: "user",
      platformOwnerId: "owner",
      originHost: "app.example",
      returnUrl: `/channels/create?channel=whatsapp&workspaceId=workspace&connectExisting=${value}`,
    }),
    undefined,
  )
  const url = new URL(result.replace("REDIRECT:", ""))
  expect(url.searchParams.get("client_id")).toBe("client")
  expect(url.searchParams.get("config_id")).toBe("config")
  expect(url.searchParams.get("redirect_uri")).toBe(
    "https://broker.example/integrations/whatsapp/callback",
  )
  expect(url.searchParams.get("state")).toBe("session.nonce")
  expect(url.searchParams.has("auth_type")).toBe(false)
  expect(JSON.parse(url.searchParams.get("extras") ?? "{}")).toEqual({
    setup: {},
    version: "v4",
    ...(value === "1"
      ? { featureType: "whatsapp_business_app_onboarding" }
      : {}),
  })
})
test("creates a first workspace and uses its custom credential callback", async () => {
  m.callback.mockResolvedValue(
    "https://custom.example/integrations/whatsapp/callback",
  )
  const result = await run("")
  expect(m.first).toHaveBeenCalledWith(
    "user",
    expect.any(Object),
    expect.any(Object),
  )
  expect(m.create.mock.calls[0][1]).toBe(m.first.mock.calls[0][1])
  expect(m.cancel.mock.calls[0][1]).toBe(m.first.mock.calls[0][1])
  expect(m.dispatch).toHaveBeenCalledWith("new-workspace")
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: "new-workspace" }),
    expect.any(Object),
  )
  expect(
    new URL(result.replace("REDIRECT:", "")).searchParams.get("redirect_uri"),
  ).toContain("custom.example")
})
test("blocked owner and missing settings cannot mint a session", async () => {
  m.access.mockResolvedValue("trialExpired")
  // The old in-page connect showed this on the WhatsApp card: so does a failed start.
  expect(await run("workspaceId=workspace&connectExisting=1")).toBe(
    "REDIRECT:/channels/create?channel=whatsapp&workspaceId=workspace&connectExisting=1&connectError=connectFailed",
  )
  expect(m.create).not.toHaveBeenCalled()
  m.access.mockResolvedValue(null)
  m.credential.mockResolvedValue(null)
  // Without a workspace it keeps a template share page's flow.
  expect(
    await run(
      `returnQuery=${encodeURIComponent("fromTemplate=1&channel=whatsapp")}`,
    ),
  ).toBe(
    "REDIRECT:/channels/create?channel=whatsapp&fromTemplate=1&connectExisting=0&connectError=connectFailed",
  )
  expect(m.first).not.toHaveBeenCalled()
  expect(m.create).not.toHaveBeenCalled()
})

test("cancels only the initiating user's pending WhatsApp sessions before creating one", async () => {
  await run("workspaceId=workspace")
  expect(m.cancel).toHaveBeenCalledWith(
    { workspaceId: "workspace", provider: "whatsapp", actorUserId: "user" },
    undefined,
  )
  expect(m.cancel.mock.invocationCallOrder[0]).toBeLessThan(
    m.create.mock.invocationCallOrder[0],
  )
})

test("reconnect freezes the owned integration and requests renewed permissions", async () => {
  const result = await run(
    "workspaceId=workspace&purpose=reconnect&integrationId=42",
  )
  expect(m.permission).toHaveBeenCalledWith("workspace", "superAdmin")
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "whatsapp_reconnect",
      platformOwnerId: "owner",
      returnUrl: "/space/workspace/settings/channels/whatsapp?integrationId=42",
    }),
    undefined,
  )
  const url = new URL(result.replace("REDIRECT:", ""))
  expect(url.searchParams.get("auth_type")).toBe("rerequest")
  expect(url.searchParams.get("state")).toBe("session.nonce")
})

test("reconnect rejects an integration outside the workspace", async () => {
  m.integration.mockResolvedValue(undefined)
  await run("workspaceId=workspace&purpose=reconnect&integrationId=42")
  expect(m.integration).toHaveBeenCalledWith({
    id: "42",
    workspaceId: "workspace",
  })
  expect(m.create).not.toHaveBeenCalled()
})

test("reconnect cannot start for a blocked workspace owner and returns to its settings page", async () => {
  m.access.mockResolvedValue("trialExpired")
  expect(
    await run("workspaceId=workspace&purpose=reconnect&integrationId=42"),
  ).toBe(
    "REDIRECT:/space/workspace/settings/channels/whatsapp?connectError=connectFailed",
  )
  expect(m.create).not.toHaveBeenCalled()
})

test("CAPI freezes its owned target and uses its dedicated configuration", async () => {
  m.credential.mockResolvedValue({
    publicConfig: {
      clientId: "client",
      configId: "config",
      capiConfigId: "capi",
      version: "v24.0",
    },
  })
  const result = await run(
    "workspaceId=workspace&purpose=capi&integrationId=42",
  )
  expect(m.permission).toHaveBeenCalledWith("workspace", "superAdmin")
  expect(m.integration).toHaveBeenCalledWith({
    id: "42",
    workspaceId: "workspace",
  })
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "capi",
      returnUrl: "/space/workspace/conversions/destinations?integrationId=42",
    }),
    undefined,
  )
  const url = new URL(result.replace("REDIRECT:", ""))
  expect(url.searchParams.get("config_id")).toBe("capi")
  expect(url.searchParams.get("state")).toBe("session.nonce")
  expect(url.searchParams.get("auth_type")).toBe("rerequest")
})

test.each([
  [
    "keeps its Conversions surface and filters",
    "destination=meta%3Awhatsapp%3A42&step=connect&edit=meta%3Awhatsapp%3A42&classification=needsAttention&q=shop",
    "/space/workspace/conversions/destinations?integrationId=42&destination=meta%3Awhatsapp%3A42&step=connect&edit=meta%3Awhatsapp%3A42&classification=needsAttention&q=shop",
  ],
  [
    "drops any other or oversized parameter",
    `integrationId=999&connectSession=1&purpose=connect&q=${"x".repeat(1001)}`,
    "/space/workspace/conversions/destinations?integrationId=42",
  ],
])("CAPI %s for its return page", async (_name, returnQuery, returnUrl) => {
  m.credential.mockResolvedValue({
    publicConfig: {
      clientId: "client",
      capiConfigId: "capi",
      version: "v24.0",
    },
  })
  await run(
    `workspaceId=workspace&purpose=capi&integrationId=42&returnQuery=${encodeURIComponent(returnQuery)}`,
  )
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "capi", returnUrl }),
    undefined,
  )
})

test("reconnect keeps no return page parameter", async () => {
  await run(
    `workspaceId=workspace&purpose=reconnect&integrationId=42&returnQuery=${encodeURIComponent("q=shop")}`,
  )
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({
      returnUrl: "/space/workspace/settings/channels/whatsapp?integrationId=42",
    }),
    undefined,
  )
})

test("CAPI refuses missing configuration or an unowned target", async () => {
  expect(
    await run(
      `workspaceId=workspace&purpose=capi&integrationId=42&returnQuery=${encodeURIComponent("destination=whatsapp:42&step=connect")}`,
    ),
  ).toBe(
    "REDIRECT:/space/workspace/conversions/destinations?destination=whatsapp%3A42&step=connect&connectError=connectFailed",
  )
  expect(m.create).not.toHaveBeenCalled()
  m.credential.mockResolvedValue({
    publicConfig: {
      clientId: "client",
      capiConfigId: "capi",
      version: "v24.0",
    },
  })
  m.integration.mockResolvedValue(undefined)
  await run("workspaceId=workspace&purpose=capi&integrationId=42")
  expect(m.create).not.toHaveBeenCalled()
})

test("CAPI requires a super admin and an eligible workspace owner", async () => {
  m.permission.mockRejectedValueOnce(new Error("DENIED"))
  expect(await run("workspaceId=workspace&purpose=capi&integrationId=42")).toBe(
    "DENIED",
  )
  m.credential.mockResolvedValue({
    publicConfig: {
      clientId: "client",
      capiConfigId: "capi",
      version: "v24.0",
    },
  })
  m.access.mockResolvedValue("trialExpired")
  await run("workspaceId=workspace&purpose=capi&integrationId=42")
  expect(m.create).not.toHaveBeenCalled()
})

test("first workspace start compensates when session creation fails", async () => {
  m.create.mockRejectedValue(new Error("session limit"))
  expect(await run("")).toBe(
    "REDIRECT:/channels/create?channel=whatsapp&connectExisting=0&connectError=connectFailed",
  )
  expect(m.compensate).toHaveBeenCalledOnce()
  expect(m.dispatch).not.toHaveBeenCalled()
})

test("first workspace owner denial rolls back before creating a session", async () => {
  m.access.mockResolvedValue("trialExpired")
  expect(await run("")).toBe(
    "REDIRECT:/channels/create?channel=whatsapp&connectExisting=0&connectError=connectFailed",
  )
  expect(m.create).not.toHaveBeenCalled()
  expect(m.compensate).toHaveBeenCalledOnce()
  expect(m.dispatch).not.toHaveBeenCalled()
})

test("a first workspace plan limit returns to the WhatsApp card with its reason and template flow", async () => {
  m.first.mockRejectedValue(
    Object.assign(new Error("limit"), { code: "workspaceLimitReached" }),
  )
  expect(await run(`returnQuery=${encodeURIComponent("fromTemplate=1")}`)).toBe(
    "REDIRECT:/channels/create?channel=whatsapp&fromTemplate=1&connectExisting=0&connectError=workspaceLimitReached",
  )
  expect(m.compensate).toHaveBeenCalledOnce()
})
