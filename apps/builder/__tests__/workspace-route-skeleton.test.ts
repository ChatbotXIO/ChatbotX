import { describe, expect, test } from "vitest"
import {
  isFullScreenWorkspaceRoute,
  resolveWorkspaceSkeletonKind,
} from "@/components/workspace-skeletons"

describe("resolveWorkspaceSkeletonKind", () => {
  test.each([
    ["/space/1/inbox", "inbox"],
    ["/space/1/dashboard", "dashboardPage"],
    ["/space/1/dashboard/contacts", "dashboard"],
    ["/space/1/dashboard/posts", "dashboard"],
    ["/space/1/dashboard/ads/messenger", "dashboardPage"],
    ["/space/1/dashboard/ads/conversion-events", "dashboardPage"],
    ["/space/1/flows", "tabbed"],
    ["/space/1/tags", "tabbed"],
    ["/space/1/automated-responses", "page"],
    ["/space/1/page-automated-responses", "page"],
    ["/space/1/automated-responses/create", "form"],
    ["/space/1/page-automated-responses/5/edit", "form"],
    ["/space/1/fb-comments", "tabbed"],
    ["/space/1/ig-comments", "tabbed"],
    ["/space/1/threads-comments", "tabbed"],
    ["/space/1/tiktok-comments", "tabbed"],
    ["/space/1/fb-comments/create", "tabbedForm"],
    ["/space/1/ig-comments/12", "tabbedForm"],
    ["/space/1/threads-comments/create", "tabbedForm"],
    ["/space/1/tiktok-comments/12/analytics", "tabbed"],
    ["/space/1/flows/create", "form"],
    ["/space/1/inbound-webhooks", "tabbed"],
    ["/space/1/webhooks", "tabbed"],
    ["/space/1/flows/12", "flowEditor"],
    ["/space/1/flows/import", "page"],
    ["/space/1/settings", "tabbed"],
    ["/space/1/settings/general", "tabbed"],
    ["/space/1/settings/channels", "tabbed"],
    ["/space/1/settings/user-persistent-menus/create", "form"],
    ["/space/1/broadcasts/create", "form"],
    ["/space/1/products/5/edit", "form"],
    ["/space/1/sequences/12", "form"],
    ["/space/1/contacts", "page"],
    ["/space/1/broadcasts/5/runs", "page"],
  ])("%s → %s", (pathname, kind) => {
    expect(resolveWorkspaceSkeletonKind(pathname)).toBe(kind)
  })
})

describe("isFullScreenWorkspaceRoute", () => {
  test.each([
    ["/space/1/flows/12", true],
    ["/space/1/flows/12/analytics", true],
    ["/space/1/flows/import/histories", true],
    ["/space/1/flows", false],
    ["/space/1/flows/import", false],
    ["/space/1/sequences/12", false],
    ["/space/1/fb-comments/12/analytics", false],
    ["/space/1/webhooks/12/analytics", false],
  ])("%s → %s", (pathname, fullScreen) => {
    expect(isFullScreenWorkspaceRoute(pathname)).toBe(fullScreen)
  })
})
