// @vitest-environment node
const SECRET_FIELDS = /verifyToken|clientSecret/

import { beforeEach, describe, expect, test, vi } from "vitest"

type Captured = {
  route: { method: string; path: string; successStatus?: number }
  uses: unknown[][]
  errors?: Record<string, unknown>
  handler?: (args: Record<string, unknown>) => Promise<unknown>
}

const { stacks, scopes, captured } = vi.hoisted(() => {
  const captured: Captured[] = []
  const scopes: string[] = []
  const stack = () => ({
    route: (route: Captured["route"]) => {
      const record: Captured = { route, uses: [] }
      captured.push(record)
      const chain: Record<string, unknown> = {}
      chain.use = (...args: unknown[]) => {
        record.uses.push(args)
        return chain
      }
      for (const name of ["input", "output"]) {
        chain[name] = () => chain
      }
      chain.errors = (errors: Record<string, unknown>) => {
        record.errors = errors
        return chain
      }
      chain.handler = (fn: Captured["handler"]) => {
        record.handler = fn
        return chain
      }
      return chain
    },
  })
  return {
    captured,
    scopes,
    stacks: {
      authorizedAPI: stack(),
      workspaceTokenAuthAPIForScope: (scope: string) => {
        scopes.push(scope)
        return stack()
      },
    },
  }
})

vi.mock("server-only", () => ({}))
vi.mock("@/orpc", () => stacks)
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: "workspaceAuthorized",
  workspacePermissionMiddleware: (key: string) => `permission:${key}`,
}))

const lib = vi.hoisted(() => ({
  previewSystemUserPagesAsOwner: vi.fn(),
  connectSystemUserPagesAsOwner: vi.fn(),
  replacePageToken: vi.fn(),
  buildMessengerCallbackUrl: vi.fn(async () => "https://app.test/cb"),
  startSystemUserConnectSession: vi.fn(),
  getOwnMetaApp: vi.fn(),
}))
vi.mock("@/features/integration-messenger/lib/system-user-connect", () => lib)
vi.mock("@/features/integration-messenger/lib/own-meta-app", () => lib)
vi.mock("@chatbotx.io/connections/messenger-system-user", () => lib)
vi.mock("@/features/connections/lib/resolve-connect-actor", () => ({
  resolveConnectActor: (context: { apiToken: { id: string } }) => ({
    actorTokenId: context.apiToken.id,
  }),
  // Only a credential that carries a person acts as one.
  resolveActingUserId: (context: { accountToken?: { userId: string } }) =>
    context.accountToken?.userId,
}))
// The shared channel routes and the other messenger routes are covered by
// their own tests.
vi.mock("@/features/channel-integrations/api/public", () => ({
  createCapiRoutes: () => ({}),
  createChannelReadRoutes: () => ({}),
  createCoexistRoute: () => ({}),
  createHandoverResumeFlowRoute: () => ({}),
}))
vi.mock("@/features/integration-messenger/comment-helpers/api/routes", () => ({
  createCommentHelperRoutes: () => ({}),
}))
vi.mock(
  "@/features/integration-messenger/actions/disconnect-messenger",
  () => ({
    disconnectMessenger: vi.fn(),
  }),
)
vi.mock(
  "@/features/integration-messenger/lib/update-messenger-settings",
  () => ({
    patchMessengerSettings: vi.fn(),
    updateMessenger: vi.fn(),
  }),
)
vi.mock("@/features/integration-messenger/queries", () => ({
  findIntegrationMessenger: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: { updateTagSync: vi.fn() },
}))

await import("@/features/integration-messenger/api/public")
await import("@/features/integration-messenger/api/system-user-private")
const {
  connectWithSystemUserTokenRequest,
  connectWithSystemUserTokenResponse,
  updateSystemUserTokenRequest,
  MAX_SYSTEM_USER_CONNECT_PAGES,
} = await import("@/features/integration-messenger/schema/system-user")
const {
  possibleErrorsOnConnectingWithSystemUserToken,
  possibleErrorsOnUpdatingSystemUserToken,
} = await import("@/lib/orpc/orpc-error-helper")

const find = (method: string, path: string) => {
  const record = captured.find(
    (entry) => entry.route.method === method && entry.route.path === path,
  )
  if (!record?.handler) {
    throw new Error(`No ${method} ${path} procedure was captured`)
  }
  return record as Captured & { handler: NonNullable<Captured["handler"]> }
}

const publicContext = {
  workspace: { id: "ws-1" },
  apiToken: { id: "token-1" },
}
const ownerAccountContext = {
  ...publicContext,
  accountToken: { userId: "owner-1" },
}

beforeEach(() => {
  for (const fn of Object.values(lib)) {
    fn.mockReset()
  }
})

describe("public System User token routes", () => {
  test("sit behind the channels scope", () => {
    expect(scopes).toContain("channels")
    expect(new Set(scopes)).toEqual(new Set(["channels"]))
  })

  test("connect without pageIds only previews and never connects", async () => {
    lib.previewSystemUserPagesAsOwner.mockResolvedValue({ mode: "preview" })

    const result = await find(
      "POST",
      "/v1/messenger-channels/system-user/connect",
    ).handler({ context: publicContext, input: { accessToken: "t" } })

    expect(result).toEqual({ mode: "preview" })
    expect(lib.previewSystemUserPagesAsOwner).toHaveBeenCalledWith({
      workspace: publicContext.workspace,
      userId: undefined,
      accessToken: "t",
    })
    expect(lib.connectSystemUserPagesAsOwner).not.toHaveBeenCalled()
  })

  test("connect with pageIds connects them as the calling token, in the token's workspace", async () => {
    lib.connectSystemUserPagesAsOwner.mockResolvedValue({ mode: "connect" })

    await find("POST", "/v1/messenger-channels/system-user/connect").handler({
      context: publicContext,
      input: { accessToken: "t", pageIds: ["1", "2"] },
    })

    expect(lib.connectSystemUserPagesAsOwner).toHaveBeenCalledWith({
      workspace: publicContext.workspace,
      userId: undefined,
      actor: { actorTokenId: "token-1" },
      accessToken: "t",
      pageIds: ["1", "2"],
    })
    expect(lib.previewSystemUserPagesAsOwner).not.toHaveBeenCalled()
  })

  test("a credential that carries a person hands that person to the owner bootstrap, on the preview and the connect", async () => {
    lib.previewSystemUserPagesAsOwner.mockResolvedValue({ mode: "preview" })
    lib.connectSystemUserPagesAsOwner.mockResolvedValue({ mode: "connect" })
    const connect = find("POST", "/v1/messenger-channels/system-user/connect")

    await connect.handler({
      context: ownerAccountContext,
      input: { accessToken: "t" },
    })
    await connect.handler({
      context: ownerAccountContext,
      input: { accessToken: "t", pageIds: ["1"] },
    })

    expect(lib.previewSystemUserPagesAsOwner).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "owner-1" }),
    )
    expect(lib.connectSystemUserPagesAsOwner).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "owner-1" }),
    )
  })

  test("the token update targets only a channel of the token's own workspace", async () => {
    lib.replacePageToken.mockResolvedValue({ dryRun: false })

    await find("PUT", "/v1/messenger-channels/{id}/system-user-token").handler({
      context: publicContext,
      input: {
        id: "9",
        accessToken: "t",
        applyTo: "same_system_user",
        dryRun: true,
      },
    })

    expect(lib.replacePageToken).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "9",
      accessToken: "t",
      applyTo: "same_system_user",
      dryRun: true,
      redirectUrl: "https://app.test/cb",
    })
  })

  test("declares every typed token error with the status the exception carries", () => {
    const declared = {
      ...possibleErrorsOnConnectingWithSystemUserToken,
      ...possibleErrorsOnUpdatingSystemUserToken,
    } as Record<string, { status: number }>

    expect(
      Object.fromEntries(
        [
          "metaTokenForAnotherApp",
          "metaTokenInvalid",
          "metaTokenNotSystemUser",
          "metaTokenMissingScopes",
          "metaAppCredentialsInvalid",
          "connectionProviderUnavailable",
          "messengerSystemUserMismatch",
        ].map((code) => [code, declared[code]?.status]),
      ),
    ).toEqual({
      metaTokenForAnotherApp: 400,
      metaTokenInvalid: 400,
      metaTokenNotSystemUser: 400,
      metaTokenMissingScopes: 400,
      metaAppCredentialsInvalid: 400,
      connectionProviderUnavailable: 502,
      messengerSystemUserMismatch: 409,
    })
  })

  test("the public response has no field for the verify token or an app secret", () => {
    const parsed = connectWithSystemUserTokenResponse.parse({
      mode: "preview",
      tokenExpiresAt: 0,
      app: {
        appId: "1",
        source: "ownApp",
        verifyToken: "v",
        clientSecret: "s",
      },
      systemUserId: "su",
      grantedScopes: null,
      missingOptionalScopes: null,
      verifyToken: "v",
      pages: [],
    })

    expect(JSON.stringify(parsed)).not.toMatch(SECRET_FIELDS)
  })

  test("the request schemas bound the page list, default the update, and trim the token", () => {
    expect(
      connectWithSystemUserTokenRequest.safeParse({
        accessToken: " t ",
        pageIds: ["1"],
      }),
    ).toMatchObject({ success: true, data: { accessToken: "t" } })
    expect(
      connectWithSystemUserTokenRequest.safeParse({
        accessToken: "t",
        pageIds: [],
      }).success,
    ).toBe(false)
    expect(
      connectWithSystemUserTokenRequest.safeParse({
        accessToken: "t",
        pageIds: Array.from(
          { length: MAX_SYSTEM_USER_CONNECT_PAGES + 1 },
          (_, index) => String(index),
        ),
      }).success,
    ).toBe(false)
    expect(
      connectWithSystemUserTokenRequest.safeParse({ accessToken: "  " })
        .success,
    ).toBe(false)
    expect(
      updateSystemUserTokenRequest.parse({ id: "9", accessToken: "t" }),
    ).toMatchObject({ applyTo: "page", dryRun: false })
    expect(
      updateSystemUserTokenRequest.safeParse({
        id: "9",
        accessToken: "t",
        applyTo: "everyone",
      }).success,
    ).toBe(false)
  })
})

describe("private System User procedures", () => {
  const sessionContext = {
    user: { id: "user-1" },
    workspace: { id: "ws-1", ownerId: "owner-1" },
  }

  test.each([
    ["POST", "/workspaces/{workspaceId}/messenger/system-user/preview"],
    ["POST", "/workspaces/{workspaceId}/messenger/system-user/session"],
    ["PUT", "/workspaces/{workspaceId}/messenger/{id}/system-user-token"],
  ])("%s %s needs a workspace member with the super-admin permission", (method, path) => {
    const { uses } = find(method, path)

    expect(uses.map(([middleware]) => middleware)).toEqual([
      "workspaceAuthorized",
      "permission:superAdmin",
    ])
  })

  test("the picker session starts as the signed-in user in the requested workspace", async () => {
    lib.startSystemUserConnectSession.mockResolvedValue({ selectPath: "/p" })

    await find(
      "POST",
      "/workspaces/{workspaceId}/messenger/system-user/session",
    ).handler({
      context: sessionContext,
      input: { workspaceId: "ws-1", accessToken: "t" },
    })

    expect(lib.startSystemUserConnectSession).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "user-1",
      accessToken: "t",
    })
  })

  test("the update dialog uses the same implementation as the public route", async () => {
    lib.replacePageToken.mockResolvedValue({ dryRun: true })

    await find(
      "PUT",
      "/workspaces/{workspaceId}/messenger/{id}/system-user-token",
    ).handler({
      context: sessionContext,
      input: {
        workspaceId: "ws-1",
        id: "9",
        accessToken: "t",
        applyTo: "page",
        dryRun: true,
      },
    })

    expect(lib.replacePageToken).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "9",
      accessToken: "t",
      applyTo: "page",
      dryRun: true,
      redirectUrl: "https://app.test/cb",
    })
  })

  test("the own Meta app read hands the signed-in user and the workspace to the owner-only helper, and is not a public route", async () => {
    lib.getOwnMetaApp.mockResolvedValue({ access: "available", app: null })

    await find(
      "GET",
      "/workspaces/{workspaceId}/messenger/own-meta-app",
    ).handler({ context: sessionContext, input: { workspaceId: "ws-1" } })

    expect(lib.getOwnMetaApp).toHaveBeenCalledWith({
      workspace: sessionContext.workspace,
      userId: "user-1",
    })
  })
})
