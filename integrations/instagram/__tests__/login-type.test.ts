import { describe, expect, test } from "vitest"
import { generateAuthUrl, resolveInstagramReconnectApp } from "../src/apis/auth"
import {
  availableInstagramLoginTypes,
  defaultInstagramLoginType,
  instagramCredentialForLogin,
  instagramLoginTypeFromAuthorizeUrl,
} from "../src/apis/login-type"

const INSTAGRAM_APP = { clientId: "ig-app-id", clientSecret: "ig-app-secret" }
const META_APP = {
  clientId: "meta-app-id",
  clientSecret: "meta-app-secret",
  unifiedLoginConfigId: "config-1",
}
const BOTH_APPS = {
  ...META_APP,
  legacyClientId: INSTAGRAM_APP.clientId,
  legacyClientSecret: INSTAGRAM_APP.clientSecret,
}

describe("availableInstagramLoginTypes", () => {
  test.each([
    ["an Instagram Login credential", INSTAGRAM_APP, ["direct"]],
    ["a Unified Login credential", META_APP, ["unified"]],
    [
      "a Unified Login credential keeping its Instagram app",
      BOTH_APPS,
      ["unified", "direct"],
    ],
    [
      "a Unified Login credential with only half of the Instagram app",
      { ...META_APP, legacyClientSecret: "ig-app-secret" },
      ["unified"],
    ],
  ])("%s", (_label, credential, expected) => {
    expect(availableInstagramLoginTypes(credential)).toEqual(expected)
    expect(defaultInstagramLoginType(credential)).toBe(expected[0])
  })
})

describe("instagramCredentialForLogin", () => {
  test("direct on a Unified Login credential swaps in the Instagram app", () => {
    expect(instagramCredentialForLogin(BOTH_APPS, "direct")).toEqual({
      ...BOTH_APPS,
      ...INSTAGRAM_APP,
      unifiedLoginConfigId: undefined,
    })
  })

  test("unified keeps the Meta app and its configuration", () => {
    expect(instagramCredentialForLogin(BOTH_APPS, "unified")).toBe(BOTH_APPS)
  })

  test("direct on an Instagram Login credential keeps it", () => {
    expect(instagramCredentialForLogin(INSTAGRAM_APP, "direct")).toBe(
      INSTAGRAM_APP,
    )
  })

  test.each([
    ["direct without a kept Instagram app", META_APP, "direct"],
    ["unified without a configuration", INSTAGRAM_APP, "unified"],
  ] as const)("%s is not offered", (_label, credential, loginType) => {
    expect(instagramCredentialForLogin(credential, loginType)).toBeNull()
  })
})

describe("instagramLoginTypeFromAuthorizeUrl", () => {
  test("reads back the login of the URL each credential builds", () => {
    const direct = instagramCredentialForLogin(BOTH_APPS, "direct")
    if (!direct) {
      throw new Error("direct login expected")
    }
    const urlFor = (credential: typeof BOTH_APPS) =>
      generateAuthUrl({
        clientId: credential.clientId,
        redirectUrl: "https://app.example.test/integrations/instagram/callback",
        unifiedLoginConfigId: credential.unifiedLoginConfigId,
      })

    expect(instagramLoginTypeFromAuthorizeUrl(urlFor(BOTH_APPS))).toBe(
      "unified",
    )
    expect(instagramLoginTypeFromAuthorizeUrl(urlFor(direct))).toBe("direct")
  })

  test.each([
    "https://business.facebook.com/v22.0/dialog/oauth?client_id=meta-app",
    "https://www.facebook.com/dialog/oauth?client_id=meta-app",
  ])("%s is Unified Login", (url) => {
    expect(instagramLoginTypeFromAuthorizeUrl(url)).toBe("unified")
  })

  test.each([
    "https://evil.example.test/dialog/oauth",
    "not a url",
  ])("%s is neither", (url) => {
    expect(instagramLoginTypeFromAuthorizeUrl(url)).toBeNull()
  })
})

describe("resolveInstagramReconnectApp with a kept Instagram app", () => {
  test("a direct channel without a stored app reconnects with the kept Instagram app", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: BOTH_APPS,
        auth: { metadata: { loginType: "direct" } },
      }),
    ).toEqual({ loginType: "direct", ...INSTAGRAM_APP })
  })

  test("a direct channel whose stored app is the Meta app reconnects with the kept Instagram app", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: BOTH_APPS,
        auth: { ...META_APP, metadata: { loginType: "direct" } },
      }),
    ).toEqual({ loginType: "direct", ...INSTAGRAM_APP })
  })

  test("a row without a login type or an app of its own reconnects through Unified Login", () => {
    expect(
      resolveInstagramReconnectApp({ credential: BOTH_APPS, auth: {} }),
    ).toEqual({ loginType: "unified", ...META_APP })
  })

  test("a Unified Login channel still reconnects through Unified Login", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: BOTH_APPS,
        auth: { ...META_APP, metadata: { loginType: "unified" } },
      }),
    ).toEqual({ loginType: "unified", ...META_APP })
  })
})
