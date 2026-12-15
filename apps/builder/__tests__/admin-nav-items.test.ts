import { describe, expect, it } from "vitest"
import { buildAdministrationItems } from "@/features/admin/components/admin-nav-items"

const t = (key: string) => key
const all = { auditLog: true, customBranding: true }
const none = { auditLog: false, customBranding: false }
const urls = (o: Parameters<typeof buildAdministrationItems>[0]) =>
  buildAdministrationItems(o).map((i) => i.url)

describe("buildAdministrationItems", () => {
  it("enterprise unlicensed shows only License", () => {
    expect(
      urls({
        t,
        entitled: false,
        licenseFeatures: none,
        cloud: false,
        enterprise: true,
      }),
    ).toEqual(["/admin/license"])
  })

  it("enterprise expired (not entitled) shows only License", () => {
    expect(
      urls({
        t,
        entitled: false,
        licenseFeatures: all,
        cloud: false,
        enterprise: true,
      }),
    ).toEqual(["/admin/license"])
  })

  it("enterprise entitled with all features shows the full list in order", () => {
    expect(
      urls({
        t,
        entitled: true,
        licenseFeatures: all,
        cloud: false,
        enterprise: true,
      }),
    ).toEqual([
      "/admin/admins",
      "/admin/audit-logs",
      "/admin/license",
      "/admin/smtp",
      "/admin/branding",
      "/admin/email-templates",
      "/admin/help-items",
    ])
  })

  it("cloud entitled has no License, SMTP or branding", () => {
    expect(
      urls({
        t,
        entitled: true,
        licenseFeatures: all,
        cloud: true,
        enterprise: true,
      }),
    ).toEqual(["/admin/admins", "/admin/audit-logs", "/admin/help-items"])
  })

  it("cloud or community unentitled is empty", () => {
    expect(
      urls({
        t,
        entitled: false,
        licenseFeatures: none,
        cloud: true,
        enterprise: true,
      }),
    ).toEqual([])
    expect(
      urls({
        t,
        entitled: false,
        licenseFeatures: none,
        cloud: false,
        enterprise: false,
      }),
    ).toEqual([])
  })
})
