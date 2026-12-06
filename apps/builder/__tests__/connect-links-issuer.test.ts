import { describe, expect, test } from "vitest"
import { resolveIssuer } from "../src/features/connect-links/lib/resolve-issuer"

describe("resolveIssuer", () => {
  test("MCP OAuth credential records the OAuth subject as issuing user", () => {
    expect(
      resolveIssuer({
        apiToken: { id: "oauth:client-1" },
        oauthPrincipal: { subject: "user-9" },
      }),
    ).toEqual({
      issuerUserId: "user-9",
      issuerTokenId: null,
      issuerCredentialId: "oauth:client-1",
    })
  })

  test("a session user wins over the OAuth subject", () => {
    expect(
      resolveIssuer({
        apiToken: { id: "mobile:1" },
        user: { id: "u1" },
        oauthPrincipal: { subject: "u2" },
      }).issuerUserId,
    ).toBe("u1")
  })

  test("workspace API token is attributed by numeric token id only", () => {
    expect(resolveIssuer({ apiToken: { id: "123" } })).toEqual({
      issuerUserId: null,
      issuerTokenId: "123",
      issuerCredentialId: null,
    })
  })

  test("account token keeps the synthetic credential id and user", () => {
    expect(
      resolveIssuer({
        apiToken: { id: "account:abc", kind: "account" },
        user: { id: "u1" },
      }),
    ).toEqual({
      issuerUserId: "u1",
      issuerTokenId: null,
      issuerCredentialId: "account:abc",
    })
  })
})
