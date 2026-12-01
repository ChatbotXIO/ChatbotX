import { describe, expect, test } from "vitest"
import {
  isValidAiPlatformCredentialPair,
  platformAiCredentialAadFor,
  platformAiCredentialSecretSchema,
} from "../src/partials/platform-ai-credential"

describe("PlatformAiCredential partial", () => {
  test("secret parses only { apiKey }", () => {
    expect(
      platformAiCredentialSecretSchema.parse({ apiKey: " sk-1 " }),
    ).toEqual({ apiKey: "sk-1" })
    expect(
      platformAiCredentialSecretSchema.safeParse({ apiKey: "k", extra: 1 })
        .success,
    ).toBe(false)
    expect(
      platformAiCredentialSecretSchema.safeParse({ apiKey: "  " }).success,
    ).toBe(false)
  })

  test("AAD is scoped and distinct from PlatformCredential AAD", () => {
    expect(
      platformAiCredentialAadFor({
        userId: null,
        kind: "agent",
        provider: "openai",
      }),
    ).toBe("platform-ai:agent:openai")
    expect(
      platformAiCredentialAadFor({
        userId: "42",
        kind: "router",
        provider: "typesafe",
      }),
    ).toBe("user-ai:42:router:typesafe")
  })

  test("valid pairs mirror the DB CHECK", () => {
    expect(isValidAiPlatformCredentialPair("agent", "muse")).toBe(true)
    expect(isValidAiPlatformCredentialPair("router", "typesafe")).toBe(true)
    expect(isValidAiPlatformCredentialPair("agent", "typesafe")).toBe(false)
    expect(isValidAiPlatformCredentialPair("router", "openrouter")).toBe(false)
  })
})
