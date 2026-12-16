// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  hasAdsReadAccess,
  hasAnyWorkspacePermission,
  hasContactsAccess,
  hasWorkspacePermission,
  PERMISSION_NAV,
  resolveWorkspaceLandingSegment,
} from "../src/lib/auth/permission-routes"

describe("workspace permission routes", () => {
  test("maps guarded workspace routes to their permission flags", () => {
    expect(PERMISSION_NAV).toMatchObject({
      dashboard: "analytics",
      flows: "flows",
      contacts: "contacts",
      pipelines: "contacts",
      broadcasts: "broadcast",
      posts: "broadcast",
      sequences: "broadcast",
      products: "ecommerce",
    })
  })

  test("allows super admins to access every mapped permission", () => {
    expect(hasWorkspacePermission({ superAdmin: true }, "flows")).toBe(true)
    expect(hasWorkspacePermission({ superAdmin: true }, "ecommerce")).toBe(true)
  })

  test("requires the requested flag when the member is not a super admin", () => {
    expect(
      hasWorkspacePermission({ superAdmin: false, flows: true }, "flows"),
    ).toBe(true)
    expect(
      hasWorkspacePermission({ superAdmin: false, flows: true }, "contacts"),
    ).toBe(false)
  })

  test("denies missing jsonb permission keys by default", () => {
    expect(hasWorkspacePermission({}, "broadcast")).toBe(false)
  })
})

describe("the ads permission", () => {
  test("the stored key is the value: an absent key is false, whatever analytics holds", () => {
    expect(hasWorkspacePermission({ analytics: true }, "ads")).toBe(false)
    expect(hasWorkspacePermission({}, "ads")).toBe(false)
    expect(hasWorkspacePermission({ analytics: true, ads: true }, "ads")).toBe(
      true,
    )
    expect(hasWorkspacePermission({ analytics: false, ads: true }, "ads")).toBe(
      true,
    )
  })

  test("a super admin holds it without the key", () => {
    expect(hasWorkspacePermission({ superAdmin: true }, "ads")).toBe(true)
  })

  test("hasAdsReadAccess passes for ads or analytics and denies the rest", () => {
    expect(hasAdsReadAccess({ ads: true })).toBe(true)
    expect(hasAdsReadAccess({ analytics: true })).toBe(true)
    expect(hasAdsReadAccess({ superAdmin: true })).toBe(true)
    expect(hasAdsReadAccess({ conversions: true, flows: true })).toBe(false)
    expect(hasAdsReadAccess({})).toBe(false)
  })

  test("hasAnyWorkspacePermission passes on any one key and denies none", () => {
    expect(hasAnyWorkspacePermission({ flows: true }, ["ads", "flows"])).toBe(
      true,
    )
    expect(
      hasAnyWorkspacePermission({ broadcast: true }, ["ads", "flows"]),
    ).toBe(false)
    expect(
      hasAnyWorkspacePermission({ superAdmin: true }, ["ads", "flows"]),
    ).toBe(true)
  })
})

describe("hasContactsAccess", () => {
  test("grants access with the full contacts flag", () => {
    expect(hasContactsAccess({ contacts: true })).toBe(true)
  })

  test("grants access with only the assigned-contacts flag", () => {
    expect(hasContactsAccess({ onlyAssignedContacts: true })).toBe(true)
  })

  test("grants access to super admins", () => {
    expect(hasContactsAccess({ superAdmin: true })).toBe(true)
  })

  test("denies access without any contacts flag", () => {
    expect(hasContactsAccess({})).toBe(false)
  })
})

describe("resolveWorkspaceLandingSegment", () => {
  test("pipelines shares the contacts-access rule with contacts and inbox", () => {
    expect(PERMISSION_NAV.pipelines).toBe(PERMISSION_NAV.contacts)
  })

  test("lands super admins on the dashboard", () => {
    expect(resolveWorkspaceLandingSegment({ superAdmin: true })).toBe(
      "dashboard",
    )
  })

  test("lands on the dashboard when analytics is granted", () => {
    expect(
      resolveWorkspaceLandingSegment({ superAdmin: false, analytics: true }),
    ).toBe("dashboard")
  })

  test("skips the dashboard and lands on flows without analytics", () => {
    expect(
      resolveWorkspaceLandingSegment({
        superAdmin: false,
        analytics: false,
        flows: true,
      }),
    ).toBe("flows")
  })

  test("lands contacts members on the inbox in nav priority order", () => {
    expect(
      resolveWorkspaceLandingSegment({
        superAdmin: false,
        analytics: false,
        flows: false,
        contacts: true,
      }),
    ).toBe("inbox")
  })

  test("lands assigned-only members on the inbox", () => {
    expect(resolveWorkspaceLandingSegment({ onlyAssignedContacts: true })).toBe(
      "inbox",
    )
  })

  test("prefers the inbox over flows for contacts members", () => {
    expect(
      resolveWorkspaceLandingSegment({ flows: true, contacts: true }),
    ).toBe("inbox")
  })

  test("lands ecommerce-only members on products", () => {
    expect(resolveWorkspaceLandingSegment({ ecommerce: true })).toBe("products")
  })

  test("lands triggers-only and webhooks-only members on their section", () => {
    expect(resolveWorkspaceLandingSegment({ triggers: true })).toBe("triggers")
    expect(resolveWorkspaceLandingSegment({ webhooks: true })).toBe("webhooks")
  })

  test("lands a conversions-only member on the Conversions section", () => {
    expect(resolveWorkspaceLandingSegment({ conversions: true })).toBe(
      "conversions",
    )
  })

  test("prefers the sections ahead of Conversions in nav order, and the dashboard for analytics readers", () => {
    expect(
      resolveWorkspaceLandingSegment({ conversions: true, contacts: true }),
    ).toBe("inbox")
    expect(
      resolveWorkspaceLandingSegment({ conversions: true, broadcast: true }),
    ).toBe("conversions")
    expect(
      resolveWorkspaceLandingSegment({ conversions: true, analytics: true }),
    ).toBe("dashboard")
  })

  test("lands an ads-only member on /ads, after every other section in nav order", () => {
    expect(
      resolveWorkspaceLandingSegment({ analytics: false, ads: true }),
    ).toBe("ads")
    expect(
      resolveWorkspaceLandingSegment({ ads: true, conversions: true }),
    ).toBe("conversions")
    expect(
      resolveWorkspaceLandingSegment({
        analytics: false,
        ads: true,
        broadcast: true,
      }),
    ).toBe("broadcasts")
  })

  test("returns null when no section is granted", () => {
    expect(resolveWorkspaceLandingSegment({})).toBeNull()
    expect(resolveWorkspaceLandingSegment({ emailAndPhone: true })).toBeNull()
  })
})
