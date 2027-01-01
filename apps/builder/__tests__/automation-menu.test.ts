import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { buildAutomationMenu } from "@/features/automation/lib/automation-menu"

const menu = (
  permissions: Partial<WorkspaceMemberPermissions>,
  pathname = "/space/w1/inbox",
) =>
  buildAutomationMenu({
    workspaceId: "w1",
    permissions,
    pathname,
  })

const labels = (permissions: Partial<WorkspaceMemberPermissions>) =>
  menu(permissions).items.map((item) => item.labelKey)

const activeLabel = (
  pathname: string,
  permissions: Partial<WorkspaceMemberPermissions> = { superAdmin: true },
) => menu(permissions, pathname).activeItem?.labelKey

describe("buildAutomationMenu", () => {
  test("a super admin sees every item in order with its landing page", () => {
    const { items, firstUrl } = menu({ superAdmin: true })

    expect(items.map((item) => [item.labelKey, item.url])).toEqual([
      ["flows.title", "/space/w1/flows"],
      ["automation.comments.title", "/space/w1/fb-comments"],
      ["keywords.title", "/space/w1/automated-responses"],
      ["sequences.title", "/space/w1/sequences"],
      ["triggers.title", "/space/w1/triggers"],
      ["webhooks.title", "/space/w1/webhooks"],
    ])
    expect(firstUrl).toBe("/space/w1/flows")
  })

  test.each([
    {
      permissions: { flows: true },
      visible: ["flows.title", "automation.comments.title"],
      landing: "/space/w1/flows",
    },
    {
      permissions: { triggers: true },
      visible: ["triggers.title"],
      landing: "/space/w1/triggers",
    },
    {
      permissions: { webhooks: true },
      visible: ["webhooks.title"],
      landing: "/space/w1/webhooks",
    },
    {
      permissions: { broadcast: true },
      visible: ["sequences.title"],
      landing: "/space/w1/sequences",
    },
    {
      permissions: { flows: true, webhooks: true },
      visible: ["flows.title", "automation.comments.title", "webhooks.title"],
      landing: "/space/w1/flows",
    },
    { permissions: {}, visible: [], landing: undefined },
  ])("shows only the items $permissions grants", ({
    permissions,
    visible,
    landing,
  }) => {
    expect(labels(permissions)).toEqual(visible)
    expect(menu(permissions).firstUrl).toBe(landing)
  })

  test.each([
    ["flows", "flows.title"],
    ["flows/", "flows.title"],
    ["flows/123/edit", "flows.title"],
    ["tags", "flows.title"],
    ["custom-fields", "flows.title"],
    ["email-topics", "flows.title"],
    ["error-logs", "flows.title"],
    ["fb-comments", "automation.comments.title"],
    ["fb-comments/create", "automation.comments.title"],
    ["ig-comments/9/edit", "automation.comments.title"],
    ["threads-comments/9/analytics", "automation.comments.title"],
    ["tiktok-comments", "automation.comments.title"],
    ["automated-responses", "keywords.title"],
    ["page-automated-responses/create", "keywords.title"],
    ["sequences/9", "sequences.title"],
    ["triggers/create", "triggers.title"],
    ["webhooks/9/edit", "webhooks.title"],
    ["inbound-webhooks", "webhooks.title"],
    ["inbound-webhooks/5/analytics", "webhooks.title"],
  ])("%s belongs to %s", (path, label) => {
    expect(activeLabel(`/space/w1/${path}`)).toBe(label)
  })

  test.each([
    "/space/w1",
    "/space/w1/",
    "/space/w1/inbox",
    "/space/w1/tools/flows",
    "/space/w1/settings/webhooks",
    "/space/w1/flows-archive",
    "/space/w1/comments",
    "/space/w2/flows",
    "/flows",
  ])("%s belongs to no item", (pathname) => {
    expect(activeLabel(pathname)).toBeUndefined()
  })

  test("a page of an item the member may not see is not active", () => {
    expect(activeLabel("/space/w1/flows", { triggers: true })).toBeUndefined()
    expect(
      activeLabel("/space/w1/automated-responses", { flows: true }),
    ).toBeUndefined()
  })
})
