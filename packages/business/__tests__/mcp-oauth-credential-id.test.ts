import { describe, expect, test } from "vitest"
import {
  oauthCredentialId,
  oauthGrantFromCredential,
} from "../src/mcp-oauth/credential-id"

describe("oauthCredentialId", () => {
  test("round-trips a grant, including a client id that holds a colon", () => {
    for (const clientId of ["client-1", "https://client.example/meta:v1"]) {
      const credentialId = oauthCredentialId({ clientId, userId: "42" })
      expect(oauthGrantFromCredential(credentialId)).toEqual({
        clientId,
        userId: "42",
      })
    }
  })

  test.each([
    null,
    "account:abc",
    "oauth:",
    "oauth:client-only",
    "oauth:client:",
  ])("reads no grant from %s", (credentialId) => {
    expect(oauthGrantFromCredential(credentialId)).toBeNull()
  })
})
