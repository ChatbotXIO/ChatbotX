import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { APIError } from "better-auth/api"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { verifyBearerToken, verifyOAuthQueryParams } = vi.hoisted(() => ({
  verifyBearerToken: vi.fn(),
  verifyOAuthQueryParams: vi.fn(),
}))

vi.mock("@better-auth/oauth-provider/resource-client", () => ({
  oauthProviderResourceClient: () => ({
    getActions: () => ({ verifyBearerToken }),
  }),
}))

vi.mock("@better-auth/oauth-provider", () => ({
  oauthProviderAuthServerMetadata: vi.fn(),
  verifyOAuthQueryParams,
}))

vi.mock("../src/keys", () => ({
  env: { BETTER_AUTH_SECRET: "test-secret" },
  getMcpResourceUrl: () => "https://app.example.com/mcp",
  getMcpResourceUrlForOrigin: (origin: string) => `${origin}/mcp`,
  getMcpProfileResourceUrls: () => [
    "https://app.example.com/mcp/openai",
    "https://app.example.com/mcp/claude",
  ],
}))

const { resolveTenantByDomain } = vi.hoisted(() => ({
  resolveTenantByDomain: vi.fn(),
}))
vi.mock("../src/tenant-context", () => ({ resolveTenantByDomain }))

vi.mock("../src/logger", () => ({ logger: { error: vi.fn() } }))

import {
  McpTokenVerificationUnavailableError,
  verifyMcpAccessToken,
  verifyMcpOAuthQuery,
} from "../src/mcp-resource"
import type { Auth } from "../src/server"

const auth = {
  $context: Promise.resolve({ baseURL: "https://app.example.com/api/auth" }),
} as unknown as Auth

const joseError = (code: string) =>
  Object.assign(new Error(code), { code, name: "JOSEError" })

describe("verifyMcpAccessToken", () => {
  beforeEach(() => {
    verifyBearerToken.mockReset()
  })

  test("returns the subject and verifies against the MCP audience, origin issuer and JWKS", async () => {
    verifyBearerToken.mockResolvedValue({
      aud: "https://app.example.com/mcp",
      client_id: "client-1",
      sub: "42",
    })

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toEqual({
      audience: "https://app.example.com/mcp",
      clientId: "client-1",
      issuer: "https://app.example.com",
      tenantId: ROOT_TENANT_ID,
      userId: "42",
    })
    expect(verifyBearerToken).toHaveBeenCalledWith("a.b.c", {
      jwksUrl: "https://app.example.com/api/auth/jwks",
      verifyOptions: {
        audience: [
          "https://app.example.com/mcp",
          "https://app.example.com/mcp/openai",
          "https://app.example.com/mcp/claude",
        ],
        issuer: "https://app.example.com",
      },
    })
  })

  test("accepts the Claude connector audience and reports it", async () => {
    verifyBearerToken.mockResolvedValue({
      aud: "https://app.example.com/mcp/claude",
      client_id: "client-1",
      sub: "42",
    })

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toMatchObject({
      audience: "https://app.example.com/mcp/claude",
    })
  })

  test("returns null when the token carries more than one MCP audience", async () => {
    verifyBearerToken.mockResolvedValue({
      aud: [
        "https://app.example.com/mcp",
        "https://app.example.com/mcp/openai",
      ],
      client_id: "client-1",
      sub: "42",
    })

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()
  })

  test("accepts an audience array holding one MCP audience plus an unrelated one", async () => {
    verifyBearerToken.mockResolvedValue({
      aud: ["https://other.example.com", "https://app.example.com/mcp/openai"],
      client_id: "client-1",
      sub: "42",
    })

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toMatchObject({
      audience: "https://app.example.com/mcp/openai",
    })
  })

  test("returns null for an expired token", async () => {
    verifyBearerToken.mockRejectedValue(
      new APIError("UNAUTHORIZED", { message: "token expired" }),
    )

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()
  })

  test("returns null for a token with another audience or a bad signature", async () => {
    verifyBearerToken.mockRejectedValue(
      new APIError("UNAUTHORIZED", { message: "invalid access token" }),
    )

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()
  })

  test("returns null for a raw jose token error", async () => {
    verifyBearerToken.mockRejectedValue(joseError("ERR_JWS_INVALID"))

    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()
  })

  test("maps JWKS infrastructure failures to an unavailable error", async () => {
    verifyBearerToken.mockRejectedValue(joseError("ERR_JWKS_TIMEOUT"))

    await expect(verifyMcpAccessToken(auth, "a.b.c")).rejects.toBeInstanceOf(
      McpTokenVerificationUnavailableError,
    )
  })

  test("rethrows non-UNAUTHORIZED API errors", async () => {
    const error = new APIError("INTERNAL_SERVER_ERROR", { message: "boom" })
    verifyBearerToken.mockRejectedValue(error)

    await expect(verifyMcpAccessToken(auth, "a.b.c")).rejects.toBe(error)
  })

  test("returns null when client_id or sub is missing", async () => {
    verifyBearerToken.mockResolvedValueOnce({ sub: "42" })
    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()

    verifyBearerToken.mockResolvedValueOnce({ client_id: "client-1" })
    await expect(verifyMcpAccessToken(auth, "a.b.c")).resolves.toBeNull()
  })
})

const unsignedJwt = (iss: string) =>
  `${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify({ iss }))}.sig`

describe("verifyMcpAccessToken on a white-label domain", () => {
  const issuer = "https://chat.reseller.test"

  beforeEach(() => {
    verifyBearerToken.mockReset()
    resolveTenantByDomain.mockReset()
  })

  test("verifies against the domain's own issuer and /mcp audience and returns the tenant", async () => {
    resolveTenantByDomain.mockResolvedValue("tenant-1")
    verifyBearerToken.mockResolvedValue({
      aud: `${issuer}/mcp`,
      client_id: "client-1",
      sub: "7",
    })

    await expect(
      verifyMcpAccessToken(auth, unsignedJwt(issuer)),
    ).resolves.toEqual({
      audience: `${issuer}/mcp`,
      clientId: "client-1",
      issuer,
      tenantId: "tenant-1",
      userId: "7",
    })
    expect(resolveTenantByDomain).toHaveBeenCalledWith("chat.reseller.test")
    expect(verifyBearerToken).toHaveBeenCalledWith(expect.any(String), {
      jwksUrl: "https://app.example.com/api/auth/jwks",
      verifyOptions: { audience: [`${issuer}/mcp`], issuer },
    })
  })

  test("rejects a domain that is not an active tenant domain without verifying", async () => {
    resolveTenantByDomain.mockResolvedValue(ROOT_TENANT_ID)

    await expect(
      verifyMcpAccessToken(auth, unsignedJwt(issuer)),
    ).resolves.toBeNull()
    expect(verifyBearerToken).not.toHaveBeenCalled()
  })

  test("rejects a token whose audience does not match its issuer", async () => {
    resolveTenantByDomain.mockResolvedValue("tenant-1")
    verifyBearerToken.mockResolvedValue({
      aud: "https://app.example.com/mcp",
      client_id: "client-1",
      sub: "7",
    })

    await expect(
      verifyMcpAccessToken(auth, unsignedJwt(issuer)),
    ).resolves.toBeNull()
  })

  test("rejects an issuer that is not a bare origin", async () => {
    await expect(
      verifyMcpAccessToken(auth, unsignedJwt(`${issuer}/path`)),
    ).resolves.toBeNull()
    expect(verifyBearerToken).not.toHaveBeenCalled()
  })
})

describe("verifyMcpOAuthQuery", () => {
  beforeEach(() => {
    verifyOAuthQueryParams.mockReset()
  })

  test("returns null for a query whose signature does not verify", async () => {
    verifyOAuthQueryParams.mockResolvedValue(false)

    await expect(
      verifyMcpOAuthQuery("client_id=client-1&sig=forged"),
    ).resolves.toBeNull()
    expect(verifyOAuthQueryParams).toHaveBeenCalledWith(
      "client_id=client-1&sig=forged",
      "test-secret",
    )
  })

  test("returns null for a signed query without a client id", async () => {
    verifyOAuthQueryParams.mockResolvedValue(true)

    await expect(verifyMcpOAuthQuery("scope=openid")).resolves.toBeNull()
  })

  test("returns the client id and space-separated scopes", async () => {
    verifyOAuthQueryParams.mockResolvedValue(true)

    await expect(
      verifyMcpOAuthQuery("client_id=client-1&scope=openid%20%20email"),
    ).resolves.toEqual({ clientId: "client-1", scopes: ["openid", "email"] })
  })
})
