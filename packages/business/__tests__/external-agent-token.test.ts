import { describe, expect, test } from "vitest"
import {
  generateExternalAgentToken,
  hashToken,
} from "../src/workspace-api-token/credentials"

const SHA256_HEX = /^[0-9a-f]{64}$/
const TOKEN_FORMAT = /^cbx_agt_[A-Za-z0-9_-]{43}$/

describe("generateExternalAgentToken", () => {
  test("mints a token the transport format check accepts", async () => {
    const { token } = await generateExternalAgentToken()

    expect(token).toMatch(TOKEN_FORMAT)
  })

  test("stores the SHA-256 of the token, never the token", async () => {
    const { token, tokenHash } = await generateExternalAgentToken()

    expect(tokenHash).toBe(await hashToken(token))
    expect(tokenHash).not.toContain(token)
    expect(tokenHash).toMatch(SHA256_HEX)
  })

  test("keeps a 12-character display prefix that is a prefix of the token", async () => {
    const { token, tokenPrefix } = await generateExternalAgentToken()

    expect(tokenPrefix).toHaveLength(12)
    expect(token.startsWith(tokenPrefix)).toBe(true)
    expect(tokenPrefix.startsWith("cbx_agt_")).toBe(true)
  })

  test("never repeats a token", async () => {
    const tokens = await Promise.all(
      Array.from({ length: 20 }, () => generateExternalAgentToken()),
    )

    expect(new Set(tokens.map(({ token }) => token)).size).toBe(20)
  })
})
