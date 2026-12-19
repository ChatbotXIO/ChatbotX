import { describe, expect, it } from "vitest"
import { buildAdminNavGroups } from "@/features/admin/components/admin-nav-items"

const t = (key: string) => key
const all = { auditLog: true, customBranding: true }
const none = { auditLog: false, customBranding: false }
type Opts = Omit<Parameters<typeof buildAdminNavGroups>[0], "billing"> & {
  billing?: boolean
}
const build = (o: Opts) => buildAdminNavGroups({ billing: false, ...o })
const groups = (o: Opts) =>
  Object.fromEntries(
    build(o).map((g) => [g.labelKey, g.items.map((i) => i.url)]),
  )
const urls = (o: Opts) => build(o).flatMap((g) => g.items.map((i) => i.url))

describe("buildAdminNavGroups", () => {
  it("enterprise unlicensed shows no gated item, only License", () => {
    const g = groups({
      t,
      entitled: false,
      licenseFeatures: none,
      cloud: false,
      enterprise: true,
    })
    expect(g.licensingGroup).toEqual(["/admin/license"])
    expect(g.administrationGroup).toBeUndefined()
    expect(g.configurationGroup).toEqual([
      "/admin/platform-credentials",
      "/admin/ai-platform",
    ])
  })

  it("entitled self-hosted with all features groups by function", () => {
    expect(
      groups({
        t,
        entitled: true,
        licenseFeatures: all,
        cloud: false,
        enterprise: true,
      }),
    ).toEqual({
      workspacesGroup: [
        "/admin/workspaces",
        "/admin/workspaces/deleted",
        "/admin/platform-channels",
        "/admin/default-template",
        "/admin/template-store",
      ],
      configurationGroup: [
        "/admin/platform-credentials",
        "/admin/ai-platform",
        "/admin/smtp",
        "/admin/branding",
        "/admin/email-templates",
        "/admin/help-items",
      ],
      administrationGroup: ["/admin/admins", "/admin/audit-logs"],
      licensingGroup: ["/admin/license"],
      toolsGroup: ["/developer/queues"],
    })
  })

  it("cloud has no License, SMTP or branding", () => {
    const u = urls({
      t,
      entitled: true,
      licenseFeatures: all,
      cloud: true,
      enterprise: true,
    })
    for (const x of [
      "/admin/license",
      "/admin/smtp",
      "/admin/branding",
      "/portal",
    ]) {
      expect(u).not.toContain(x)
    }
    expect(u).toContain("/admin/help-items")
  })

  it("plans portal item sits after License, cross-zone, only when entitled, non-cloud and billing on", () => {
    const base = {
      t,
      licenseFeatures: all,
      cloud: false,
      enterprise: true,
      billing: true,
    }
    expect(groups({ ...base, entitled: true }).licensingGroup).toEqual([
      "/admin/license",
      "/portal",
    ])
    const item = build({ ...base, entitled: true })
      .flatMap((g) => g.items)
      .find((i) => i.url === "/portal")
    expect(item?.crossZone).toBe(true)
    expect(item?.title).toBe("manageSidebar.portalBilling")
    expect(urls({ ...base, entitled: false })).not.toContain("/portal")
    expect(urls({ ...base, entitled: true, cloud: true })).not.toContain(
      "/portal",
    )
    expect(urls({ ...base, entitled: true, billing: false })).not.toContain(
      "/portal",
    )
  })
})
