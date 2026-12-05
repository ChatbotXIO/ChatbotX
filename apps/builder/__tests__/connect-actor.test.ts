// @vitest-environment node

import { accountCredentialId } from "@chatbotx.io/business/account-api-token/credential-id"
import { describe, expect, test } from "vitest"
import { resolveIssuer } from "../src/features/connect-links/lib/resolve-issuer"
import { resolveConnectActor } from "../src/features/connections/lib/resolve-connect-actor"

const token = (kind: string, id: string) => ({ id, kind }) as never

describe("resolveConnectActor", () => {
  test("a workspace token is recorded by its row id", () => {
    expect(resolveConnectActor({ apiToken: token("workspace", "77") })).toEqual(
      { actorTokenId: "77" },
    )
  })

  test("an account token records its user, never the synthetic id (FK-safe)", () => {
    const actor = resolveConnectActor({
      apiToken: token("account", accountCredentialId("9")),
      accountToken: { id: "9", userId: "user-5" } as never,
    })
    expect(actor).toEqual({ actorUserId: "user-5" })
  })

  test("MCP OAuth records the OAuth subject", () => {
    expect(
      resolveConnectActor({
        apiToken: token("oauth", "oauth:c:u"),
        oauthPrincipal: { subject: "user-8" } as never,
      }),
    ).toEqual({ actorUserId: "user-8" })
  })

  test("a credential with no user is refused", () => {
    expect(() =>
      resolveConnectActor({ apiToken: token("mobile", "mobile:x") }),
    ).toThrow()
  })
})

describe("issuer / credential id agreement", () => {
  test("the credential id a link stores is the one deleting the token revokes", () => {
    const id = accountCredentialId("42")
    expect(
      resolveIssuer({ apiToken: { id, kind: "account" }, user: { id: "u" } })
        .issuerCredentialId,
    ).toBe(id)
  })
})
