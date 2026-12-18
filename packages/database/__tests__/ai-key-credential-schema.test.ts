import { describe, expect, test } from "vitest"
import {
  aiKeyCredentialPublicSchema,
  aiKeyCredentialSchema,
  aiKeyCredentialTypeByProvider,
  aiKeyProviders,
  credentialPublicSchemas,
  credentialSchemas,
  credentialTypes,
} from "../src/partials/credential"

describe("AI key credential types", () => {
  test.each(
    aiKeyProviders.options,
  )("%s maps to a registered credential type with both schemas", (provider) => {
    const type = aiKeyCredentialTypeByProvider[provider]
    expect(credentialTypes.options).toContain(type)
    expect(credentialSchemas[type]).toBe(aiKeyCredentialSchema)
    expect(credentialPublicSchemas[type]).toBe(aiKeyCredentialPublicSchema)
  })

  // The credential service builds `publicConfig` by parsing the full config
  // with the type's public schema, so a `{ apiKey }` config must parse.
  test.each(
    aiKeyProviders.options,
  )("%s public config is derived from a full config without apiKey", (provider) => {
    const type = aiKeyCredentialTypeByProvider[provider]
    const full = credentialSchemas[type].parse({ apiKey: "sk-test-1234abcd" })
    const pub = credentialPublicSchemas[type].parse(full)
    expect(pub).toEqual({ keyLast4: "abcd" })
    expect(JSON.stringify(pub)).not.toContain("sk-test")
  })

  test("each provider has its own credential type", () => {
    const types = aiKeyProviders.options.map(
      (provider) => aiKeyCredentialTypeByProvider[provider],
    )
    expect(new Set(types).size).toBe(aiKeyProviders.options.length)
  })
})

describe("aiKeyCredentialSchema", () => {
  test("accepts a non-empty apiKey", () => {
    expect(aiKeyCredentialSchema.parse({ apiKey: "sk-test-1234" })).toEqual({
      apiKey: "sk-test-1234",
    })
  })

  test("rejects an empty apiKey", () => {
    expect(aiKeyCredentialSchema.safeParse({ apiKey: "" }).success).toBe(false)
  })

  test("rejects a missing apiKey", () => {
    expect(aiKeyCredentialSchema.safeParse({}).success).toBe(false)
  })
})

describe("aiKeyCredentialPublicSchema", () => {
  test("keeps only the last 4 characters of the key", () => {
    const parsed = aiKeyCredentialPublicSchema.parse({
      apiKey: "sk-secret-abcd",
    })
    expect(parsed).toEqual({ keyLast4: "abcd" })
    expect(parsed).not.toHaveProperty("apiKey")
  })

  test("gives no hint for a key too short to hide", () => {
    expect(aiKeyCredentialPublicSchema.parse({ apiKey: "abcdefg" })).toEqual({
      keyLast4: "",
    })
  })

  test("rejects a config without apiKey", () => {
    expect(
      aiKeyCredentialPublicSchema.safeParse({ keyLast4: "abcd" }).success,
    ).toBe(false)
  })
})
