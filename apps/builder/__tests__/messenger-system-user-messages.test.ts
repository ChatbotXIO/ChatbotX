import { ORPCError } from "@orpc/client"
import { describe, expect, test } from "vitest"
import messages from "../messages/en.json"
import {
  SYSTEM_USER_CONFLICT_KEYS,
  SYSTEM_USER_PAGE_OUTCOME_KEYS,
  SYSTEM_USER_UNAVAILABLE_KEYS,
  systemUserErrorMessage,
  systemUserUpdateErrorMessage,
} from "../src/features/integration-messenger/lib/system-user-messages"
import { SYSTEM_USER_SCOPE_FEATURE_KEYS } from "../src/features/integration-messenger/lib/system-user-permissions"

const lookup = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        typeof node === "object" && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      messages,
    )

/** A translator that echoes the key and its values, so a test sees which message was picked. */
const echo = (key: string, values?: Record<string, string | number>) =>
  values ? `${key}|${JSON.stringify(values)}` : key

const ERROR_KEY_PREFIX = /^messenger\.systemUser\.errors\./

const TYPED_CODES = [
  "metaTokenForAnotherApp",
  "metaTokenInvalid",
  "metaTokenNotSystemUser",
  "metaTokenMissingScopes",
  "metaAppCredentialsInvalid",
  "connectionProviderUnavailable",
  "messengerSystemUserMismatch",
  "metaOwnAppChanged",
  "metaOwnAppInUse",
  "connectionManualTokenUpdateRequired",
  "connectSessionLimitReached",
] as const

describe("systemUserErrorMessage", () => {
  test.each(TYPED_CODES)("%s has its own translated message", (code) => {
    const text = systemUserErrorMessage(
      new ORPCError(code, { message: "server text" }),
      echo,
    )

    expect(text).toMatch(ERROR_KEY_PREFIX)
    expect(lookup(text.split("|")[0] ?? "")).toEqual(expect.any(String))
  })

  test("lists the missing permissions of a token", () => {
    const text = systemUserErrorMessage(
      new ORPCError("metaTokenMissingScopes", {
        data: { missingScopes: "pages_messaging,pages_show_list" },
        message: "server text",
      }),
      echo,
    )

    expect(text).toContain("pages_messaging, pages_show_list")
  })

  test("passes the Page count of an app in use", () => {
    const text = systemUserErrorMessage(
      new ORPCError("metaOwnAppInUse", {
        data: { connectedPageCount: 3 },
        message: "server text",
      }),
      echo,
    )

    expect(text).toContain('"count":3')
  })

  test("another app's token names the app to add in the connect flow, and the Page's own app in an update", () => {
    const error = new ORPCError("metaTokenForAnotherApp", {
      data: { appId: "123", appName: "Acme" },
      message: "server text",
    })

    expect(systemUserErrorMessage(error, echo)).toContain(
      "tokenForAnotherAppNamed",
    )
    expect(systemUserUpdateErrorMessage(error, echo)).toBe(
      "messenger.systemUser.errors.tokenForAnotherApp",
    )
  })

  test("the update text is the connect text for every other error", () => {
    const error = new ORPCError("metaTokenInvalid", { message: "server text" })

    expect(systemUserUpdateErrorMessage(error, echo)).toBe(
      systemUserErrorMessage(error, echo),
    )
  })

  test("falls back to the server message for another code, then to the generic one", () => {
    expect(
      systemUserErrorMessage(
        new ORPCError("notFound", { message: "Page gone" }),
        echo,
      ),
    ).toBe("Page gone")
    expect(systemUserErrorMessage(new Error("boom"), echo)).toBe(
      "messages.errorLoadingData",
    )
  })
})

describe("System User outcome messages", () => {
  const maps = {
    conflicts: SYSTEM_USER_CONFLICT_KEYS,
    outcomes: SYSTEM_USER_PAGE_OUTCOME_KEYS,
    unavailable: SYSTEM_USER_UNAVAILABLE_KEYS,
    features: SYSTEM_USER_SCOPE_FEATURE_KEYS,
  }

  test.each(
    Object.entries(maps),
  )("every %s key exists in en.json", (_name, keys) => {
    for (const key of Object.values(keys)) {
      expect(lookup(key), key).toEqual(expect.any(String))
    }
  })
})
