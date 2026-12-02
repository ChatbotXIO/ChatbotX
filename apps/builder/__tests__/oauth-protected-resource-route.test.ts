// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"
import { GET } from "@/app/.well-known/oauth-protected-resource/[...path]/route"
import {
  getMcpPublicPath,
  getMcpPublicUrl,
} from "@/features/mcp-oauth/lib/mcp-oauth"

const env = vi.hoisted(() => ({
  BETTER_AUTH_URL: "https://app.chatbotx.io",
  MCP_PUBLIC_URL: undefined as string | undefined,
  NEXT_PUBLIC_BUILDER_URL: "https://app.chatbotx.io",
}))
vi.mock("@/env", () => ({ env }))

const tenant = vi.hoisted(() => ({ id: "1" }))
vi.mock("@chatbotx.io/auth/tenant", () => ({
  resolveTenantByDomain: async () => tenant.id,
}))

const getMetadata = async (
  path: string[],
  origin = "https://app.chatbotx.io",
) =>
  await GET(
    new Request(origin, {
      headers: {
        "x-forwarded-host": new URL(origin).host,
        "x-forwarded-proto": new URL(origin).protocol.replace(":", ""),
      },
    }),
    {
      params: Promise.resolve({ path }),
    },
  )

describe("OAuth protected resource discovery on a reseller domain", () => {
  beforeEach(() => {
    tenant.id = "42"
  })

  test("advertises the domain's own origin as resource and issuer", async () => {
    const response = await getMetadata(
      ["mcp", "messages"],
      "https://chat.acme.com",
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      authorization_servers: ["https://chat.acme.com"],
      bearer_methods_supported: ["header"],
      resource: "https://chat.acme.com/mcp",
    })
  })

  test("404s instead of throwing for a non-loopback http origin", async () => {
    const response = await getMetadata(["mcp"], "http://chat.acme.com")

    expect(response.status).toBe(404)
  })

  test("404s a port-qualified custom-domain origin", async () => {
    const response = await getMetadata(["mcp"], "https://chat.acme.com:8443")

    expect(response.status).toBe(404)
  })

  test.each([
    ["openai"],
    ["claude"],
  ])("404s the %s connector profile", async (profile) => {
    const response = await getMetadata(
      ["mcp", profile],
      "https://chat.acme.com",
    )

    expect(response.status).toBe(404)
  })
})

describe("OAuth protected resource discovery", () => {
  beforeEach(() => {
    tenant.id = "1"
    env.MCP_PUBLIC_URL = undefined
  })

  test("serves metadata for the configured MCP prefix", async () => {
    const response = await getMetadata(["mcp", "messages"])

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      authorization_servers: ["https://app.chatbotx.io"],
      bearer_methods_supported: ["header"],
      resource: "https://app.chatbotx.io/mcp",
    })
  })

  test.each([
    [["mcp", "openai"], "https://app.chatbotx.io/mcp/openai"],
    [["mcp", "claude"], "https://app.chatbotx.io/mcp/claude"],
    [["mcp", "claude", "nested"], "https://app.chatbotx.io/mcp/claude"],
  ])("advertises the exact connector-profile resource for %j", async (path, resource) => {
    const response = await getMetadata(path)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ resource })
  })

  test("does not treat a profile-name prefix as the profile", async () => {
    const response = await getMetadata(["mcp", "claude-other"])

    await expect(response.json()).resolves.toMatchObject({
      resource: "https://app.chatbotx.io/mcp",
    })
  })

  test("returns 404 when the configured MCP URL has no path", async () => {
    env.MCP_PUBLIC_URL = "https://app.chatbotx.io"

    expect((await getMetadata(["mcp"])).status).toBe(404)
  })

  test("returns 404 when the MCP URL has another origin", async () => {
    env.MCP_PUBLIC_URL = "https://mcp.chatbotx.io/mcp"

    expect((await getMetadata(["mcp"])).status).toBe(404)
  })

  test("normalizes a configured trailing slash", async () => {
    env.MCP_PUBLIC_URL = "https://app.chatbotx.io/mcp/"

    const response = await getMetadata(["mcp"])
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      resource: "https://app.chatbotx.io/mcp",
    })
  })

  test("returns 404 for a prefix lookalike", async () => {
    expect((await getMetadata(["mcp-client"])).status).toBe(404)
  })

  test("uses the fallback or configured MCP URL without a trailing slash", () => {
    expect(getMcpPublicUrl()).toBe("https://app.chatbotx.io/mcp")
    expect(getMcpPublicPath()).toBe("/mcp")

    env.MCP_PUBLIC_URL = "https://app.chatbotx.io/mcp/"

    expect(getMcpPublicUrl()).toBe("https://app.chatbotx.io/mcp")
    expect(getMcpPublicPath()).toBe("/mcp")
  })
})
