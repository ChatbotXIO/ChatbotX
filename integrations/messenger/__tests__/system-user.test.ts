import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

vi.mock("../src/lib/http-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/http-client")>()),
  facebookGraphClient: { get: vi.fn() },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const {
  buildSystemUserCandidates,
  DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE,
  inspectAccessToken,
  listSystemUserPages,
  readTokenApp,
  readTokenSubject,
} = await import("../src/apis/system-user")
const { facebookGraphClient } = await import("../src/lib/http-client")
const { isSystemUserAuth, loginTypeOf } = await import("../src/schema")

const mockGet = facebookGraphClient.get as MockInstance

const credential = {
  clientId: "app-1",
  clientSecret: "app-secret",
  verifyToken: "verify-1",
  version: "v23.0",
}

describe("readTokenApp and readTokenSubject", () => {
  beforeEach(() => {
    mockGet.mockReset()
  })

  test("the app a token was issued to is read with the token in a header, never in the URL", async () => {
    mockGet.mockResolvedValueOnce({ id: "app-1", name: "My app" })

    await expect(
      readTokenApp({ accessToken: "pasted-token", version: "v23.0" }),
    ).resolves.toEqual({ appId: "app-1", name: "My app" })

    expect(mockGet).toHaveBeenCalledWith("v23.0/app", {
      searchParams: { fields: "id,name" },
      headers: { Authorization: "Bearer pasted-token" },
    })
    expect(
      JSON.stringify(mockGet.mock.calls[0]?.[1]?.searchParams),
    ).not.toContain("pasted-token")
  })

  test("a reply without an app id is not accepted", async () => {
    mockGet.mockResolvedValueOnce({ name: "No id" })

    await expect(readTokenApp({ accessToken: "pasted-token" })).rejects.toThrow(
      "Unexpected app response",
    )
  })

  test("the id a token acts as is read with the token in a header", async () => {
    mockGet.mockResolvedValueOnce({
      id: "su-1",
      name: "Bot",
      metadata: { type: "user" },
    })

    await expect(
      readTokenSubject({ accessToken: "pasted-token", version: "v23.0" }),
    ).resolves.toEqual({ id: "su-1", type: "user" })

    expect(mockGet).toHaveBeenCalledWith("v23.0/me", {
      searchParams: { fields: "id,name", metadata: "1" },
      headers: { Authorization: "Bearer pasted-token" },
    })
  })

  test("a Page token reads as a page node", async () => {
    mockGet.mockResolvedValueOnce({
      id: "page-1",
      name: "Page One",
      metadata: { type: "page" },
    })

    await expect(
      readTokenSubject({ accessToken: "pasted-token" }),
    ).resolves.toEqual({ id: "page-1", type: "page" })
  })

  test("a reply without metadata has no node type", async () => {
    mockGet.mockResolvedValueOnce({ id: "su-1" })

    await expect(
      readTokenSubject({ accessToken: "pasted-token" }),
    ).resolves.toEqual({ id: "su-1", type: null })
  })

  test("a reply without an id is not accepted", async () => {
    mockGet.mockResolvedValueOnce({})

    await expect(
      readTokenSubject({ accessToken: "pasted-token" }),
    ).rejects.toThrow("Unexpected me response")
  })
})

describe("inspectAccessToken", () => {
  beforeEach(() => {
    mockGet.mockReset()
  })

  test("returns the typed token facts and sends the app token as a header", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        is_valid: true,
        app_id: "app-1",
        type: "SYSTEM_USER",
        user_id: "su-1",
        expires_at: 0,
        scopes: ["pages_messaging"],
      },
    })

    const result = await inspectAccessToken({
      inputToken: "pasted-token",
      appAccessToken: "app-1|app-secret",
      version: "v23.0",
    })

    expect(result).toEqual({
      isValid: true,
      appId: "app-1",
      type: "SYSTEM_USER",
      userId: "su-1",
      expiresAt: 0,
      scopes: ["pages_messaging"],
      error: null,
    })
    expect(mockGet).toHaveBeenCalledWith("v23.0/debug_token", {
      searchParams: { input_token: "pasted-token" },
      headers: { Authorization: "Bearer app-1|app-secret" },
    })
  })

  test("scopes missing from the response are null, not an empty list", async () => {
    mockGet.mockResolvedValueOnce({
      data: { is_valid: true, app_id: "app-1" },
    })
    const missing = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    })

    mockGet.mockResolvedValueOnce({
      data: { is_valid: true, app_id: "app-1", scopes: [] },
    })
    const empty = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    })

    expect(missing.scopes).toBeNull()
    expect(missing.userId).toBeNull()
    expect(empty.scopes).toEqual([])
  })

  test("expiresAt is null when Meta does not say and 0 when the token never expires", async () => {
    mockGet.mockResolvedValueOnce({ data: { is_valid: true } })
    const unreported = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    })
    mockGet.mockResolvedValueOnce({
      data: { is_valid: true, expires_at: 0 },
    })
    const never = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    })

    expect(unreported.expiresAt).toBeNull()
    expect(never.expiresAt).toBe(0)
  })

  test("an invalid token is reported with Meta's reason, not thrown", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        is_valid: false,
        error: { code: 190, subcode: 463, message: "expired" },
      },
    })

    const result = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    })

    expect(result.isValid).toBe(false)
    expect(result.appId).toBeNull()
    expect(result.error).toEqual({
      code: 190,
      subcode: 463,
      message: "expired",
    })
  })

  test.each([
    { name: "a wrong-typed field", data: { is_valid: true, app_id: 42 } },
    { name: "no is_valid", data: { app_id: "app-1" } },
    { name: "an empty payload", data: undefined },
  ])("$name is a retryable 502, not a bad request", async ({ data }) => {
    mockGet.mockResolvedValueOnce({ data })

    const error = await inspectAccessToken({
      inputToken: "t",
      appAccessToken: "a|b",
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      httpStatusCode: 502,
      code: DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE,
    })
  })
})

describe("listSystemUserPages availability", () => {
  beforeEach(() => {
    mockGet.mockReset()
  })

  const page = (
    id: string,
    overrides: { access_token?: string; tasks?: string[] },
  ) => ({ id, name: `Page ${id}`, ...overrides })

  test.each([
    {
      name: "token and MESSAGING",
      page: page("ok", { access_token: "t", tasks: ["MESSAGING", "MANAGE"] }),
      reason: undefined,
    },
    {
      name: "token and only MESSAGING",
      page: page("only", { access_token: "t", tasks: ["MESSAGING"] }),
      reason: undefined,
    },
    {
      name: "token, other tasks only",
      page: page("other", { access_token: "t", tasks: ["MANAGE", "ANALYZE"] }),
      reason: "insufficientPermissions",
    },
    {
      name: "token, empty tasks",
      page: page("empty", { access_token: "t", tasks: [] }),
      reason: "insufficientPermissions",
    },
    {
      name: "token, tasks missing",
      page: page("none", { access_token: "t" }),
      reason: "insufficientPermissions",
    },
    {
      name: "no token, MESSAGING",
      page: page("notoken", { tasks: ["MESSAGING"] }),
      reason: "missingAccessToken",
    },
    {
      name: "blank token, MESSAGING",
      page: page("blank", { access_token: "  ", tasks: ["MESSAGING"] }),
      reason: "missingAccessToken",
    },
    {
      name: "no token, no tasks",
      page: page("nothing", {}),
      reason: "missingAccessToken",
    },
  ])("$name", async ({ page: listed, reason }) => {
    mockGet.mockResolvedValueOnce({ data: [listed] })

    const [result] = await listSystemUserPages({ accessToken: "su-token" })

    expect(result?.isConnectable).toBe(reason === undefined)
    expect(result?.unavailableReason).toBe(reason)
  })

  test("sorts connectable pages first and walks every paging cursor", async () => {
    mockGet
      .mockResolvedValueOnce({
        data: [page("blocked", { access_token: "t", tasks: ["MANAGE"] })],
        paging: {
          cursors: { after: "c1" },
          next: "https://graph.facebook.com/v23.0/me/accounts?after=c1",
        },
      })
      .mockResolvedValueOnce({
        data: [page("ok", { access_token: "t", tasks: ["MESSAGING"] })],
      })

    const result = await listSystemUserPages({
      accessToken: "su-token",
      version: "v23.0",
    })

    expect(result.map((entry) => entry.id)).toEqual(["ok", "blocked"])
    expect(mockGet).toHaveBeenCalledTimes(2)
    expect(mockGet).toHaveBeenLastCalledWith("v23.0/me/accounts", {
      searchParams: expect.objectContaining({
        after: "c1",
        access_token: "su-token",
      }),
    })
  })
})

describe("buildSystemUserCandidates", () => {
  const pages = [
    {
      id: "p-1",
      name: "Page 1",
      access_token: "page-token-1",
      tasks: ["MESSAGING"],
      isConnectable: true,
    },
    {
      id: "p-2",
      name: "Page 2",
      tasks: ["MESSAGING"],
      isConnectable: false,
      unavailableReason: "missingAccessToken" as const,
    },
  ]
  const build = () =>
    buildSystemUserCandidates({
      credential,
      redirectUrl: "https://app.example.test/callback",
      systemUserId: "su-1",
      pages,
    })

  test("carries only page tokens and stamps the System User identity", () => {
    const candidates = build()

    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      sourceId: "p-1",
      displayName: "Page 1",
      auth: {
        authType: "oauth2",
        clientId: "app-1",
        tokens: { accessToken: "page-token-1" },
        metadata: {
          pageId: "p-1",
          pageName: "Page 1",
          version: "v23.0",
          loginType: "systemUser",
          systemUserId: "su-1",
        },
      },
    })
    expect(candidates[0]?.unavailableReason).toBeUndefined()
    expect(candidates[1]?.unavailableReason).toBe("missingAccessToken")
    expect(candidates[1]?.auth.tokens.accessToken).toBe("")
    expect(isSystemUserAuth(candidates[0]?.auth ?? {})).toBe(true)
  })
})

describe("a Page's login type, decided by metadata.loginType alone", () => {
  test.each([
    { name: "no metadata", auth: {}, loginType: "facebookLogin" },
    {
      name: "no marker",
      auth: { metadata: {} },
      loginType: "facebookLogin",
    },
    {
      name: "the Facebook Login marker",
      auth: { metadata: { loginType: "facebookLogin" as const } },
      loginType: "facebookLogin",
    },
    {
      name: "the System User marker without an id",
      auth: { metadata: { loginType: "systemUser" as const } },
      loginType: "systemUser",
    },
    {
      name: "the System User marker with a blank id (the id is read separately)",
      auth: {
        metadata: { loginType: "systemUser" as const, systemUserId: " " },
      },
      loginType: "systemUser",
    },
  ])("$name is $loginType", ({ auth, loginType }) => {
    expect(loginTypeOf(auth)).toBe(loginType)
    expect(isSystemUserAuth(auth)).toBe(loginType === "systemUser")
  })
})
