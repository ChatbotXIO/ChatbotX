import { describe, expect, test } from "vitest"
import {
  findSystemUserReplaceBlocker,
  readMessengerAuthIdentity,
} from "../src/integration-messenger/system-user-auth"

const auth = (
  appId: string,
  login?: { loginType: "facebookLogin" | "systemUser"; systemUserId?: string },
) => ({
  clientId: appId,
  tokens: { accessToken: `${appId}-token` },
  metadata: login ?? {},
})

describe("readMessengerAuthIdentity", () => {
  test("a row with no loginType is a Facebook Login row; a System User row is decided by loginType alone", () => {
    expect(readMessengerAuthIdentity(auth("app-1")).loginType).toBe(
      "facebookLogin",
    )
    expect(
      readMessengerAuthIdentity(auth("app-1", { loginType: "systemUser" }))
        .loginType,
    ).toBe("systemUser")
  })

  test("reads the app, token and System User, and tolerates an auth that does not parse", () => {
    expect(
      readMessengerAuthIdentity(
        auth("app-1", { loginType: "systemUser", systemUserId: "su-1" }),
      ),
    ).toEqual({
      appId: "app-1",
      accessToken: "app-1-token",
      loginType: "systemUser",
      systemUserId: "su-1",
    })
    expect(readMessengerAuthIdentity("garbage")).toEqual({
      appId: undefined,
      accessToken: undefined,
      loginType: "facebookLogin",
      systemUserId: undefined,
    })
  })
})

describe("findSystemUserReplaceBlocker", () => {
  const systemUser = (appId: string, systemUserId: string) =>
    auth(appId, { loginType: "systemUser", systemUserId })

  test.each([
    {
      name: "the same app and System User",
      stored: systemUser("app-1", "su-1"),
      incoming: systemUser("app-1", "su-1"),
      blocker: null,
    },
    {
      name: "a Facebook Login Page of the same app (conversion)",
      stored: auth("app-1"),
      incoming: systemUser("app-1", "su-1"),
      blocker: null,
    },
    {
      name: "a legacy row of the same app (conversion)",
      stored: auth("app-1", { loginType: "facebookLogin" }),
      incoming: systemUser("app-1", "su-1"),
      blocker: null,
    },
    {
      name: "another app",
      stored: auth("app-1"),
      incoming: systemUser("app-2", "su-1"),
      blocker: "appChanged",
    },
    {
      name: "another app for a System User Page",
      stored: systemUser("app-1", "su-1"),
      incoming: systemUser("app-2", "su-1"),
      blocker: "appChanged",
    },
    {
      name: "another System User",
      stored: systemUser("app-1", "su-1"),
      incoming: systemUser("app-1", "su-2"),
      blocker: "systemUserChanged",
    },
  ])("$name -> $blocker", ({ stored, incoming, blocker }) => {
    expect(findSystemUserReplaceBlocker(stored, incoming)).toBe(blocker)
  })
})
