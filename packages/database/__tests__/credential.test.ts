import { describe, expect, test } from "vitest"
import {
  credentialPublicSchemas,
  credentialSchemas,
  credentialStoredPublicConfigSchemas,
  credentialTypes,
  giphyCredentialUpdateSchema,
  googleAdsCredentialPublicSchema,
  googleAdsCredentialSchema,
  googleAdsCredentialUpdateSchema,
  googleCredentialPublicSchema,
  googleCredentialSchema,
  googleCredentialUpdateSchema,
  instagramCredentialUpdateSchema,
  messengerCredentialUpdateSchema,
  resolveCredentialNotice,
  smtpCredentialUpdateSchema,
  stripeCredentialUpdateSchema,
  tiktokAdsCredentialPublicSchema,
  tiktokAdsCredentialSchema,
  tiktokAdsCredentialUpdateSchema,
  tiktokCredentialUpdateSchema,
  whatsappCredentialUpdateSchema,
  zaloCredentialUpdateSchema,
} from "../src/partials/credential"

describe("credential update schemas", () => {
  test.each([
    [
      "WhatsApp",
      whatsappCredentialUpdateSchema,
      {
        clientId: " client-id ",
        version: " v25.0 ",
        configId: " config-id ",
        systemUserId: " system-user-id ",
        businessId: " business-id ",
        businessName: " business name ",
        verifyToken: " verify-token ",
        clientSecret: " client-secret ",
        systemUserToken: " system-user-token ",
      },
    ],
    [
      "Messenger",
      messengerCredentialUpdateSchema,
      {
        clientId: " client-id ",
        version: " v25.0 ",
        verifyToken: " verify-token ",
        clientSecret: " client-secret ",
      },
    ],
    [
      "Google",
      googleCredentialUpdateSchema,
      {
        clientId: " client-id ",
        clientSecret: " client-secret ",
        verifyToken: " verify-token ",
      },
    ],
    [
      "Instagram",
      instagramCredentialUpdateSchema,
      {
        clientId: " client-id ",
        version: " v25.0 ",
        verifyToken: " verify-token ",
        clientSecret: " client-secret ",
      },
    ],
    [
      "Zalo",
      zaloCredentialUpdateSchema,
      {
        clientId: " client-id ",
        version: " v25.0 ",
        verifyToken: " verify-token ",
        clientSecret: " client-secret ",
      },
    ],
    ["GIPHY", giphyCredentialUpdateSchema, { apiKey: " api-key " }],
    [
      "Stripe",
      stripeCredentialUpdateSchema,
      {
        publishableKey: " publishable-key ",
        verifyToken: " verify-token ",
        secretKey: " secret-key ",
        connectClientId: " ca_client123 ",
      },
    ],
    [
      "TikTok",
      tiktokCredentialUpdateSchema,
      {
        clientId: " client-id ",
        clientSecret: " client-secret ",
      },
    ],
  ])("trims %s credential values", (_name, schema, input) => {
    const result = schema.parse(input)

    for (const value of Object.values(result)) {
      if (typeof value === "string") {
        expect(value).toBe(value.trim())
      }
    }
  })

  test("rejects blank required values", () => {
    const result = messengerCredentialUpdateSchema.safeParse({
      clientId: "   ",
      version: "v25.0",
      verifyToken: "verify-token",
      clientSecret: "client-secret",
    })

    expect(result.success).toBe(false)
  })

  test("preserves optional values while trimming them when provided", () => {
    const result = whatsappCredentialUpdateSchema.parse({
      clientId: "client-id",
      version: "v25.0",
      configId: "config-id",
      systemUserId: "system-user-id",
      businessId: " business-id ",
      businessName: "business name",
      verifyToken: "verify-token",
      clientSecret: "client-secret",
      systemUserToken: "system-user-token",
    })

    expect(result.businessId).toBe("business-id")
  })

  test("keeps SMTP validation for trimmed email and coerced port", () => {
    const result = smtpCredentialUpdateSchema.parse({
      host: " smtp.example.com ",
      port: "2525",
      username: " username ",
      password: "",
      fromEmail: " sender@example.com ",
      fromName: " Sender ",
    })

    expect(result).toMatchObject({
      host: "smtp.example.com",
      port: 2525,
      username: "username",
      fromEmail: "sender@example.com",
      fromName: "Sender",
    })
  })
})

describe("googleAds credential", () => {
  const base = {
    clientId: "client-id",
    clientSecret: "client-secret",
    developerToken: "dev-token",
  }

  test("requires client id and client secret; the developer token is optional", () => {
    expect(googleAdsCredentialSchema.parse(base)).toEqual(base)
    for (const field of ["clientId", "clientSecret"]) {
      const { [field]: _omitted, ...rest } = base as Record<string, string>
      expect(googleAdsCredentialSchema.safeParse(rest).success).toBe(false)
    }
    const { developerToken: _token, ...withoutToken } = base
    expect(googleAdsCredentialSchema.parse(withoutToken)).toEqual(withoutToken)
  })

  test("a stored credential without uploadMethod still parses (absent = Data Manager)", () => {
    expect(googleAdsCredentialSchema.parse(base).uploadMethod).toBeUndefined()
  })

  test.each([
    "dataManager",
    "legacy",
  ] as const)("accepts uploadMethod %s", (uploadMethod) => {
    expect(
      googleAdsCredentialSchema.parse({ ...base, uploadMethod }).uploadMethod,
    ).toBe(uploadMethod)
  })

  test("accessLevel is optional (absent = explorer), accepts the three levels and is public", () => {
    expect(googleAdsCredentialSchema.parse(base).accessLevel).toBeUndefined()
    for (const accessLevel of ["explorer", "basic", "standard"] as const) {
      expect(
        googleAdsCredentialSchema.parse({ ...base, accessLevel }).accessLevel,
      ).toBe(accessLevel)
      expect(
        googleAdsCredentialPublicSchema.parse({ ...base, accessLevel })
          .accessLevel,
      ).toBe(accessLevel)
    }
    expect(
      googleAdsCredentialUpdateSchema.safeParse({
        clientId: "c",
        accessLevel: "premium",
      }).success,
    ).toBe(false)
  })

  test("rejects an unknown uploadMethod", () => {
    expect(
      googleAdsCredentialSchema.safeParse({ ...base, uploadMethod: "soap" })
        .success,
    ).toBe(false)
  })

  test("the public projection exposes the client id and upload method only", () => {
    expect(googleAdsCredentialPublicSchema.parse(base)).toEqual({
      clientId: "client-id",
      hasDeveloperToken: true,
    })
    const { developerToken: _token, ...withoutToken } = base
    expect(googleAdsCredentialPublicSchema.parse(withoutToken)).toEqual({
      clientId: "client-id",
      hasDeveloperToken: false,
    })
    expect(
      googleAdsCredentialPublicSchema.parse({
        ...base,
        uploadMethod: "legacy",
      }),
    ).toEqual({
      clientId: "client-id",
      uploadMethod: "legacy",
      hasDeveloperToken: true,
    })
  })

  test("the update schema trims values and treats the secrets as optional", () => {
    expect(
      googleAdsCredentialUpdateSchema.parse({
        clientId: " client-id ",
        clientSecret: " secret ",
        developerToken: " token ",
      }),
    ).toEqual({
      clientId: "client-id",
      clientSecret: "secret",
      developerToken: "token",
    })
    expect(
      googleAdsCredentialUpdateSchema.parse({ clientId: "client-id" }),
    ).toEqual({ clientId: "client-id" })
    expect(
      googleAdsCredentialUpdateSchema.parse({
        clientId: "client-id",
        uploadMethod: "legacy",
      }),
    ).toEqual({ clientId: "client-id", uploadMethod: "legacy" })
    expect(
      googleAdsCredentialUpdateSchema.safeParse({
        clientId: "client-id",
        uploadMethod: "x",
      }).success,
    ).toBe(false)
    expect(
      googleAdsCredentialUpdateSchema.safeParse({ clientId: " " }).success,
    ).toBe(false)
  })

  test("the google credential no longer carries an Ads developer token", () => {
    const parsed = googleCredentialSchema.parse({
      clientId: "c",
      clientSecret: "s",
      verifyToken: "v",
      adsDeveloperToken: "t",
    })
    expect(parsed).not.toHaveProperty("adsDeveloperToken")
    expect(googleCredentialPublicSchema.parse(parsed)).toEqual({
      clientId: "c",
    })
  })
})

describe("tiktokAds credential", () => {
  const base = {
    appId: "app-1",
    secret: "secret-1",
    authorizationUrl:
      "https://business-api.tiktok.com/portal/auth?app_id=app-1&state=your_custom_params&redirect_uri=https%3A%2F%2Fexample.com",
  }

  test("requires app id, secret and authorization URL", () => {
    expect(tiktokAdsCredentialSchema.parse(base)).toEqual(base)
    for (const field of ["appId", "secret", "authorizationUrl"]) {
      const { [field]: _omitted, ...rest } = base as Record<string, string>
      expect(tiktokAdsCredentialSchema.safeParse(rest).success).toBe(false)
    }
  })

  test("the public projection never carries the secret", () => {
    expect(tiktokAdsCredentialPublicSchema.parse(base)).toEqual({
      appId: "app-1",
      authorizationUrl: base.authorizationUrl,
    })
  })

  test.each([
    "https://business-api.tiktok.com/portal/auth",
    "https://ads.tiktok.com/marketing_api/auth?app_id=1",
  ])("accepts the TikTok https URL %s", (authorizationUrl) => {
    expect(
      tiktokAdsCredentialUpdateSchema.safeParse({
        appId: "app-1",
        authorizationUrl,
      }).success,
    ).toBe(true)
  })

  test.each([
    ["a non-TikTok host", "https://evil.example.com/auth"],
    ["a look-alike host", "https://business-api.tiktok.com.evil.example/auth"],
    ["plain http", "http://business-api.tiktok.com/portal/auth"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["not a URL", "business-api.tiktok.com/portal/auth"],
  ])("rejects %s", (_label, authorizationUrl) => {
    expect(
      tiktokAdsCredentialUpdateSchema.safeParse({
        appId: "app-1",
        authorizationUrl,
      }).success,
    ).toBe(false)
  })

  test("a blank secret is allowed on update (keeps the stored one)", () => {
    expect(
      tiktokAdsCredentialUpdateSchema.safeParse({
        appId: "app-1",
        authorizationUrl: base.authorizationUrl,
      }).success,
    ).toBe(true)
  })
})

describe("reseller_api credential", () => {
  const value = {
    apiKeyHash: "a".repeat(64),
    keyPrefix: "rsk_1234",
    createdAt: "2026-12-23T00:00:00.000Z",
  }

  test("is a credential type whose value keeps the key hash", () => {
    expect(credentialTypes.parse("reseller_api")).toBe("reseller_api")
    expect(credentialSchemas.reseller_api.parse(value)).toEqual(value)
  })

  test("never puts the key hash in the public config", () => {
    expect(credentialPublicSchemas.reseller_api.parse(value)).toEqual({
      keyPrefix: value.keyPrefix,
      createdAt: value.createdAt,
    })
  })

  test.each([
    "apiKeyHash",
    "keyPrefix",
    "createdAt",
  ])("requires %s", (field) => {
    expect(
      credentialSchemas.reseller_api.safeParse({ ...value, [field]: undefined })
        .success,
    ).toBe(false)
  })
})

describe("metaOwnApp credential", () => {
  const value = {
    clientId: "app-1",
    clientSecret: "secret-1",
    verifyToken: "verify-1",
    version: "v23.0",
  }

  test("is a credential type holding the Messenger app fields, without the Facebook Login for Business config", () => {
    expect(credentialTypes.parse("metaOwnApp")).toBe("metaOwnApp")
    expect(credentialSchemas.metaOwnApp.parse(value)).toEqual(value)
    expect(
      credentialSchemas.metaOwnApp.parse({
        ...value,
        marketingMessagesConfigId: "cfg-1",
      }),
    ).toEqual(value)
  })

  test("exposes the app id, version and webhook verify token, never the secret", () => {
    expect(credentialPublicSchemas.metaOwnApp.parse(value)).toEqual({
      clientId: "app-1",
      version: "v23.0",
      verifyToken: "verify-1",
    })
  })

  test.each([
    "clientId",
    "clientSecret",
    "verifyToken",
    "version",
  ])("requires %s", (field) => {
    expect(
      credentialSchemas.metaOwnApp.safeParse({ ...value, [field]: undefined })
        .success,
    ).toBe(false)
  })
})

describe("zalo credential public view", () => {
  const stored = credentialStoredPublicConfigSchemas.zalo

  test("a row saved by the old form reads as not entered, without the token", () => {
    const view = stored?.parse({
      clientId: "app",
      version: "v2.0",
      verifyToken: "made-up",
    })

    expect(view).toEqual({
      clientId: "app",
      version: "v2.0",
      hasVerifyToken: false,
    })
    expect(view).not.toHaveProperty("verifyToken")
  })

  test("a row saved by the new form keeps hasVerifyToken", () => {
    expect(
      stored?.parse({ clientId: "app", version: "v2.0", hasVerifyToken: true }),
    ).toEqual({ clientId: "app", version: "v2.0", hasVerifyToken: true })
  })

  test("the public schema derives hasVerifyToken and never carries a secret", () => {
    const config = {
      clientId: "app",
      version: "v2.0",
      verifyToken: "oa-secret-key",
      clientSecret: "app-secret",
    }

    const withKey = credentialPublicSchemas.zalo.parse(config)
    const withoutKey = credentialPublicSchemas.zalo.parse({
      ...config,
      verifyToken: "",
    })

    expect(withKey).toEqual({
      clientId: "app",
      version: "v2.0",
      hasVerifyToken: true,
    })
    expect(withoutKey).toMatchObject({ hasVerifyToken: false })
    for (const view of [withKey, withoutKey]) {
      expect(view).not.toHaveProperty("verifyToken")
      expect(view).not.toHaveProperty("clientSecret")
    }
  })
})

describe("resolveCredentialNotice", () => {
  const stored = { clientId: "app", version: "v2.0" }

  test("a zalo row saved by the old form with a token must enter the key again", () => {
    expect(
      resolveCredentialNotice("zalo", { ...stored, verifyToken: "made-up" }),
    ).toBe("reenterWebhookSecret")
  })

  test("an old zalo row with an empty token has no notice", () => {
    expect(
      resolveCredentialNotice("zalo", { ...stored, verifyToken: "" }),
    ).toBeNull()
  })

  test("a zalo row saved by the new form has no notice", () => {
    expect(
      resolveCredentialNotice("zalo", { ...stored, hasVerifyToken: true }),
    ).toBeNull()
  })

  test("a type without a rule has no notice", () => {
    expect(
      resolveCredentialNotice("messenger", { ...stored, verifyToken: "x" }),
    ).toBeNull()
  })

  test.each([
    null,
    "text",
    7,
    { verifyToken: 5 },
    { hasVerifyToken: "yes" },
  ])("a malformed stored value (%j) has no notice", (malformed) => {
    expect(resolveCredentialNotice("zalo", malformed)).toBeNull()
  })
})
