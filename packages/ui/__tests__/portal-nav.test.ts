import { describe, expect, test } from "vitest"
import {
  filterPortalPlatformNav,
  portalPlatformNavConfigs,
} from "../src/config/portal-nav"

const visible = (canManageCredentials: boolean, canManageReseller: boolean) =>
  filterPortalPlatformNav({ canManageCredentials, canManageReseller }).map(
    ({ key, path }) => [key, path],
  )

describe("filterPortalPlatformNav", () => {
  test("gives an active reseller all 8 items in /manage order", () => {
    expect(visible(true, true)).toEqual([
      ["platformCredentials", "/manage/platform-credentials"],
      ["channels", "/manage/platform-channels"],
      ["aiPlatform", "/manage/ai-platform"],
      ["defaultTemplate", "/manage/default-template"],
      ["templateStore", "/manage/template-store"],
      ["platformBranding", "/manage/branding"],
      ["emailTemplates", "/manage/email-templates"],
      ["helpLinks", "/manage/help-items"],
    ])
  })

  test("gives only Platform Credentials with the credential permission alone", () => {
    expect(visible(true, false)).toEqual([
      ["platformCredentials", "/manage/platform-credentials"],
    ])
  })

  test("hides Platform Credentials without the credential permission", () => {
    expect(visible(false, true).map(([key]) => key)).toEqual(
      portalPlatformNavConfigs.slice(1).map((item) => item.key),
    )
  })

  test("gives nothing without any permission", () => {
    expect(visible(false, false)).toEqual([])
  })
})
