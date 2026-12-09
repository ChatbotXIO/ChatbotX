import { runInNewContext } from "node:vm"
import { DEFAULT_SERVER_ERROR_MESSAGE } from "next-safe-action"
import { beforeEach, describe, expect, test, vi } from "vitest"

const SCRIPT_RE = /<script>([\s\S]*?)<\/script>/

const mocks = vi.hoisted(() => ({
  findByNonce: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  permission: vi.fn(),
  claimCompletion: vi.fn(),
  completeAuthorization: vi.fn(),
  fail: vi.fn(),
  cancel: vi.fn(),
  connect: vi.fn(),
  reconnect: vi.fn(),
  capi: vi.fn(),
  user: vi.fn(),
  relay: vi.fn(),
  warn: vi.fn(),
}))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  connectSessionService: mocks,
  workspaceService: { findById: vi.fn(async () => ({ id: "workspace" })) },
}))
vi.mock("@/features/integration-whatsapp/actions/connect-number", () => ({
  connectWhatsappNumber: mocks.connect,
}))
vi.mock("@/features/integration-whatsapp/actions/reconnect-core", () => ({
  reconnectWhatsapp: mocks.reconnect,
}))
vi.mock("@/features/integration-whatsapp/actions/connect-capi-core", () => ({
  connectWhatsappCapi: mocks.capi,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: mocks.permission,
}))
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: vi.fn(),
  workspaceAccessDenialException: () => new Error("denied"),
}))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUser: mocks.user }))
vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: mocks.relay,
  sanitizeReferer: async (url: string) => url,
}))
vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  getPublicUrlFromRequest: (request: Request) => request.url,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/lib/log", () => ({ logger: { warn: mocks.warn, error: vi.fn() } }))

const session = {
  id: "123",
  provider: "whatsapp",
  purpose: "connect",
  workspaceId: "workspace",
  actorUserId: "user",
  platformOwnerId: "platform-owner",
  originHost: "app.example",
  returnUrl:
    "/channels/create?channel=whatsapp&workspaceId=workspace&connectExisting=1",
  status: "pending",
}
const request = async (
  query = "code=secret&state=123.nonce",
  host = "app.example",
) => {
  const { GET } = await import("@/app/integrations/whatsapp/callback/route")
  const { NextRequest } = await import("next/server")
  return GET(
    new NextRequest(`https://${host}/integrations/whatsapp/callback?${query}`),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByNonce.mockResolvedValue(session)
  mocks.user.mockResolvedValue({ id: "user" })
  mocks.relay.mockResolvedValue(null)
  mocks.claimCompletion.mockResolvedValue(session)
  mocks.permission.mockResolvedValue(undefined)
  mocks.findByIdForWorkspace.mockResolvedValue({
    ...session,
    status: "completed",
  })
  mocks.completeAuthorization.mockResolvedValue(undefined)
  mocks.connect.mockResolvedValue({
    type: "connected",
    workspaceId: "workspace",
    redirectUrl: "/space/workspace",
    outcome: { status: "connected" },
  })
})

describe("WhatsApp session callback", () => {
  test("relays a foreign host before authenticating or claiming", async () => {
    mocks.relay.mockResolvedValue(
      "https://app.example/integrations/whatsapp/callback?code=secret&state=123.nonce",
    )
    const response = await request(undefined, "broker.example")
    expect(response.headers.get("location")).toContain("app.example")
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  test("claims once and connects with frozen intent; final URL contains no code", async () => {
    const response = await request()
    expect(mocks.connect).toHaveBeenCalledWith({
      userId: "user",
      platformOwnerId: "platform-owner",
      input: {
        code: "secret",
        workspaceId: "workspace",
        connectExisting: true,
        manualConnect: false,
      },
    })
    expect(mocks.claimCompletion).toHaveBeenCalledWith({
      id: "123",
      workspaceId: "workspace",
    })
    expect(mocks.completeAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        providerResult: expect.objectContaining({ type: "connected" }),
      }),
    )
    expect(response.headers.get("location")).toContain("connectSession=123")
    expect(response.headers.get("location")).not.toContain("secret")
  })
  test.each([
    "unknown",
    "id",
    "provider",
    "purpose",
    "wrong user",
    "consumed",
  ])("rejects %s without connecting", async (reason) => {
    if (reason === "unknown") {
      mocks.findByNonce.mockResolvedValue(undefined)
    }
    if (reason === "id") {
      mocks.findByNonce.mockResolvedValue({ ...session, id: "456" })
    }
    if (reason === "provider") {
      mocks.findByNonce.mockResolvedValue({ ...session, provider: "messenger" })
    }
    if (reason === "purpose") {
      mocks.findByNonce.mockResolvedValue({
        ...session,
        purpose: "facebook_ads",
      })
    }
    if (reason === "wrong user") {
      mocks.user.mockResolvedValue({ id: "other" })
    }
    if (reason === "consumed") {
      mocks.claimCompletion.mockRejectedValue(new Error("consumed"))
    }
    const response = await request()
    expect(mocks.connect).not.toHaveBeenCalled()
    if (["unknown", "id", "provider", "purpose"].includes(reason)) {
      expect(response.status).toBe(404)
      expect(mocks.claimCompletion).not.toHaveBeenCalled()
    }
    if (reason === "consumed") {
      expect(response.headers.get("location")).toContain("connectSession=123")
      expect(mocks.warn).toHaveBeenCalledWith(
        { err: expect.any(Error), sessionId: "123" },
        expect.any(String),
      )
    }
    if (reason === "wrong user") {
      expect(mocks.claimCompletion).not.toHaveBeenCalled()
      expect(mocks.fail).toHaveBeenCalled()
    }
  })
  test("cancels an access denial after claiming", async () => {
    await request("error=access_denied&state=123.nonce")
    expect(mocks.cancel).toHaveBeenCalledWith({
      id: "123",
      workspaceId: "workspace",
    })
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  test.each([
    [
      {
        type: "phoneNumberSelection",
        signupSessionId: "pick",
        phoneNumbers: [],
      },
      "connectSession=123",
    ],
    [{ type: "noPhoneNumberCandidates" }, "connectSession=123"],
    [{ type: "phoneNumbersAlreadyConnected" }, "connectSession=123"],
    [{ kind: "sessionError", code: "credentialMissing" }, "connectSession=123"],
    [
      {
        kind: "outcome",
        outcome: { status: "failed", reason: "providerRejected" },
      },
      "connectSession=123",
    ],
  ])("maps result %#", async (result, expected) => {
    mocks.connect.mockResolvedValue(result)
    const response = await request()
    expect(response.headers.get("location")).toContain(expected)
    expect(
      [mocks.completeAuthorization, mocks.fail].some((mock) =>
        mock.mock.calls.some(
          ([arg]) =>
            JSON.stringify(arg.providerResult) === JSON.stringify(result),
        ),
      ),
    ).toBe(true)
  })
  test("keeps follow-up warnings", async () => {
    mocks.connect.mockResolvedValue({
      type: "connected",
      workspaceId: "workspace",
      redirectUrl: "/space/workspace",
      outcome: { warning: "followUpFailed" },
    })
    expect((await request()).headers.get("location")).toContain(
      "connectSession=123",
    )
  })
  test.each([
    "error=access_denied",
    "error=provider_failure",
    "missing",
  ])("redirects pre-core %s without credentials in the URL", async (query) => {
    const response = await request(`${query}&state=123.nonce`)
    const location = response.headers.get("location") ?? ""
    expect(location).toContain("connectSession=123")
    expect(location).not.toContain("whatsapp_connect")
    expect(location).not.toContain("secret")
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  test("stores the client-safe result without the authorization code", async () => {
    await request()
    const payload = mocks.completeAuthorization.mock.calls[0][0].providerResult
    expect(JSON.stringify(payload)).not.toContain("secret")
    expect(JSON.stringify(payload)).not.toContain("accessToken")
  })
  test("missing user cannot claim or connect", async () => {
    mocks.user.mockResolvedValue(null)
    await request()
    expect(mocks.claimCompletion).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  test("core failure fails the session and redirects with internalError", async () => {
    mocks.connect.mockRejectedValue(new Error("failed"))
    const response = await request()
    expect(mocks.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "internal_error",
        statuses: ["authorized"],
      }),
    )
    expect(response.headers.get("location")).toContain("connectSession=123")
  })
  test("returns to the create page without the frozen intent", async () => {
    const location = (await request()).headers.get("location") ?? ""
    expect(new URL(location).pathname).toBe("/channels/create")
    expect(new URL(location).searchParams.get("workspaceId")).toBe("workspace")
    expect(location).not.toContain("connectExisting")
  })
  test.each([
    "connect",
    "whatsapp_reconnect",
    "capi",
  ])("rechecks the start permission before completing %s", async (purpose) => {
    mocks.findByNonce.mockResolvedValue({
      ...session,
      purpose,
      returnUrl: "/back?integrationId=42",
    })
    mocks.permission.mockRejectedValue(new Error("NOT_FOUND"))
    await request()
    expect(mocks.permission).toHaveBeenCalledWith("workspace", "superAdmin")
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.reconnect).not.toHaveBeenCalled()
    expect(mocks.capi).not.toHaveBeenCalled()
    expect(mocks.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "internal_error",
        statuses: ["authorized"],
      }),
    )
  })
  test("a duplicate callback stops waiting after the bounded wait", async () => {
    mocks.claimCompletion.mockRejectedValue(new Error("claimed"))
    mocks.findByIdForWorkspace.mockResolvedValue({
      ...session,
      status: "authorized",
    })
    const response = await request()
    expect(mocks.findByIdForWorkspace).toHaveBeenCalledTimes(30)
    expect(mocks.fail).not.toHaveBeenCalled()
    expect(response.headers.get("location")).toContain("connectSession=123")
  })
  test("a duplicate callback returns only after the claiming request settles", async () => {
    mocks.claimCompletion.mockRejectedValue(new Error("claimed"))
    mocks.findByIdForWorkspace
      .mockResolvedValueOnce({ ...session, status: "authorized" })
      .mockResolvedValueOnce({ ...session, status: "authorized" })
      .mockResolvedValueOnce({ ...session, status: "completed" })
    const response = await request()
    expect(mocks.findByIdForWorkspace).toHaveBeenCalledTimes(3)
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(response.headers.get("location")).toContain("connectSession=123")
  })
  test("continues the legacy popup relay", async () => {
    const state = btoa(JSON.stringify({ referer: "https://app.example" }))
    const response = await request(
      `code=legacy&state=${encodeURIComponent(state)}`,
    )
    expect(await response.text()).toContain("window.opener.postMessage")
    expect(mocks.findByNonce).not.toHaveBeenCalled()
  })
})

test("dispatches reconnect using the frozen target and stores its result", async () => {
  mocks.findByNonce.mockResolvedValue({
    ...session,
    purpose: "whatsapp_reconnect",
    returnUrl: "/space/workspace/settings/channels/whatsapp?integrationId=42",
  })
  mocks.reconnect.mockResolvedValue({ ok: true })
  const response = await request()
  expect(mocks.reconnect).toHaveBeenCalledWith(
    expect.objectContaining({
      code: "secret",
      platformOwnerId: "platform-owner",
      integrationWhatsappId: "42",
      workspaceId: "workspace",
    }),
  )
  expect(mocks.completeAuthorization).toHaveBeenCalledWith(
    expect.objectContaining({ providerResult: { ok: true } }),
  )
  expect(response.headers.get("location")).toContain(
    "/space/workspace/settings/channels/whatsapp?connectSession=123",
  )
})

test("stores the reconnect phone mismatch for the return page", async () => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  mocks.findByNonce.mockResolvedValue({
    ...session,
    purpose: "whatsapp_reconnect",
    returnUrl: "/space/workspace/settings/channels/whatsapp?integrationId=42",
  })
  mocks.reconnect.mockRejectedValue(new ChatbotXException("phone mismatch"))
  const response = await request()
  expect(mocks.fail).toHaveBeenCalledWith(
    expect.objectContaining({
      providerResult: { error: "phone mismatch" },
      statuses: ["authorized"],
    }),
  )
  expect(response.headers.get("location")).toContain("connectSession=123")
})

test("returns CAPI to the destination and wizard step it started from", async () => {
  mocks.findByNonce.mockResolvedValue({
    ...session,
    purpose: "capi",
    returnUrl:
      "/space/workspace/conversions/destinations?integrationId=42&destination=whatsapp%3A42&step=connect",
  })
  mocks.capi.mockResolvedValue({ success: true })
  const location = new URL((await request()).headers.get("location") ?? "")
  expect(location.pathname).toBe("/space/workspace/conversions/destinations")
  expect(Object.fromEntries(location.searchParams)).toEqual({
    destination: "whatsapp:42",
    step: "connect",
    connectSession: "123",
  })
})

test("dispatches CAPI to its frozen target and stores its result", async () => {
  mocks.findByNonce.mockResolvedValue({
    ...session,
    purpose: "capi",
    returnUrl: "/space/workspace/conversions/destinations?integrationId=42",
  })
  mocks.capi.mockResolvedValue({ success: true })
  const response = await request()
  expect(mocks.capi).toHaveBeenCalledWith(
    expect.objectContaining({
      code: "secret",
      integrationId: "42",
      workspaceId: "workspace",
    }),
  )
  expect(mocks.completeAuthorization).toHaveBeenCalledWith(
    expect.objectContaining({ providerResult: { success: true } }),
  )
  expect(response.headers.get("location")).toContain(
    "/space/workspace/conversions/destinations?connectSession=123",
  )
})

test.each([
  ["a client-facing error's own message", true, "plan limit"],
  [
    "the generic message for any other error",
    false,
    DEFAULT_SERVER_ERROR_MESSAGE,
  ],
])("stores %s for a failed connect, as the old action showed", async (_name, clientFacing, stored) => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  mocks.connect.mockRejectedValue(
    clientFacing ? new ChatbotXException("plan limit") : new Error("db down"),
  )
  await request()
  expect(mocks.fail).toHaveBeenCalledWith(
    expect.objectContaining({
      errorCode: "internal_error",
      providerResult: { error: stored },
    }),
  )
})

test("stores a CAPI failure for restoration", async () => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  mocks.findByNonce.mockResolvedValue({
    ...session,
    purpose: "capi",
    returnUrl: "/space/workspace/conversions/destinations?integrationId=42",
  })
  mocks.capi.mockRejectedValue(new ChatbotXException("failed CAPI"))
  await request()
  expect(mocks.fail).toHaveBeenCalledWith(
    expect.objectContaining({ providerResult: { error: "failed CAPI" } }),
  )
})

test.each([
  "missing",
  "throws",
])("legacy relay shows retry message when opener %s", async (reason) => {
  const state = btoa(JSON.stringify({ referer: "https://app.example" }))
  const response = await request(
    `code=legacy&state=${encodeURIComponent(state)}`,
  )
  const html = await response.text()
  const script = html.match(SCRIPT_RE)?.[1]
  expect(script).toBeDefined()
  const message = { textContent: "initial" }
  const close = vi.fn()
  const opener =
    reason === "missing"
      ? null
      : {
          postMessage: () => {
            throw new Error("blocked")
          },
        }
  runInNewContext(script as string, {
    window: { opener, close, setTimeout: vi.fn() },
    document: { getElementById: () => message },
  })
  expect(message.textContent).toBe("embeddedSignupRelayFailed")
  expect(close).not.toHaveBeenCalled()
})
