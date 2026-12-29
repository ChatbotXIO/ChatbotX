import {
  type WorkspaceMemberPermissions,
  workspaceMemberPermissionsSchema,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  hasAdsReadAccess,
  hasContactsAccess,
  hasConversionsReadAccess,
  hasFolderTypeAccess,
  hasLeadDataAccess,
  hasWorkspacePermission,
} from "../src/workspace-member/permissions"

const SECTION_KEYS = ["triggers", "webhooks", "conversions", "ads"] as const

// The jsonb a member stored before the section keys existed (analytics on, so `ads` must not inherit it).
const LEGACY_PERMISSIONS = {
  superAdmin: false,
  analytics: true,
  flows: false,
  contacts: true,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
}

describe("section permission keys (triggers / webhooks / conversions / ads)", () => {
  test("a legacy stored row parses with every new key off", () => {
    const parsed = workspaceMemberPermissionsSchema.parse(LEGACY_PERMISSIONS)

    for (const key of SECTION_KEYS) {
      expect(parsed[key]).toBe(false)
    }
    expect(parsed.analytics).toBe(true)
  })

  test.each(SECTION_KEYS)("%s needs its own key or superAdmin", (key) => {
    const legacy = workspaceMemberPermissionsSchema.parse(LEGACY_PERMISSIONS)

    expect(hasWorkspacePermission(legacy, key)).toBe(false)
    expect(hasWorkspacePermission({ ...legacy, [key]: true }, key)).toBe(true)
    expect(hasWorkspacePermission({ ...legacy, superAdmin: true }, key)).toBe(
      true,
    )
  })

  test("one section key does not grant another", () => {
    const triggersOnly: Partial<WorkspaceMemberPermissions> = {
      triggers: true,
    }

    expect(hasWorkspacePermission(triggersOnly, "webhooks")).toBe(false)
    expect(hasWorkspacePermission(triggersOnly, "conversions")).toBe(false)
  })
})

describe("hasConversionsReadAccess", () => {
  test.each([
    ["analytics", { analytics: true }, true],
    ["conversions", { conversions: true }, true],
    ["superAdmin", { superAdmin: true }, true],
    ["triggers and webhooks only", { triggers: true, webhooks: true }, false],
    ["contacts only", { contacts: true }, false],
    ["no keys", {}, false],
  ])("%s -> %s", (_label, permissions, expected) => {
    expect(hasConversionsReadAccess(permissions)).toBe(expected)
  })
})

describe("hasAdsReadAccess", () => {
  test.each([
    ["ads", { ads: true }, true],
    ["analytics", { analytics: true }, true],
    ["superAdmin", { superAdmin: true }, true],
    ["conversions and flows only", { conversions: true, flows: true }, false],
    ["no keys", {}, false],
  ])("%s -> %s", (_label, permissions, expected) => {
    expect(hasAdsReadAccess(permissions)).toBe(expected)
  })
})

describe("hasFolderTypeAccess", () => {
  test("trigger and webhook folders follow their own key", () => {
    expect(hasFolderTypeAccess({ triggers: true }, "trigger")).toBe(true)
    expect(hasFolderTypeAccess({ webhooks: true }, "trigger")).toBe(false)
    expect(hasFolderTypeAccess({ webhooks: true }, "webhook")).toBe(true)
    expect(hasFolderTypeAccess({ triggers: true }, "webhook")).toBe(false)
    expect(hasFolderTypeAccess({ superAdmin: true }, "webhook")).toBe(true)
  })

  test("other folder types keep their workspace-member-only access", () => {
    expect(hasFolderTypeAccess({}, "tag")).toBe(true)
    expect(hasFolderTypeAccess({}, "flow")).toBe(true)
  })
})

describe("hasWorkspacePermission (moved from apps/builder)", () => {
  test("superAdmin bypasses any specific flag", () => {
    expect(hasWorkspacePermission({ superAdmin: true }, "flows")).toBe(true)
  })

  test("requires the specific flag when not superAdmin", () => {
    expect(
      hasWorkspacePermission({ superAdmin: false, flows: true }, "flows"),
    ).toBe(true)
    expect(hasWorkspacePermission({ superAdmin: false }, "flows")).toBe(false)
  })

  test("fails closed on a missing key", () => {
    expect(hasWorkspacePermission({}, "flows")).toBe(false)
  })
})

describe("hasContactsAccess (moved from apps/builder)", () => {
  test("true for contacts", () => {
    expect(hasContactsAccess({ contacts: true })).toBe(true)
  })

  test("true for onlyAssignedContacts", () => {
    expect(hasContactsAccess({ onlyAssignedContacts: true })).toBe(true)
  })

  test("false with neither flag", () => {
    expect(hasContactsAccess({ analytics: true })).toBe(false)
  })
})

describe("hasLeadDataAccess", () => {
  test("needs ads and email-and-phone, and no limit to assigned contacts", () => {
    expect(hasLeadDataAccess({ ads: true, emailAndPhone: true })).toBe(true)
    expect(hasLeadDataAccess({ ads: true })).toBe(false)
    expect(hasLeadDataAccess({ emailAndPhone: true })).toBe(false)
    expect(
      hasLeadDataAccess({
        ads: true,
        emailAndPhone: true,
        onlyAssignedContacts: true,
      }),
    ).toBe(false)
  })

  test("a super admin passes whatever else is set", () => {
    expect(
      hasLeadDataAccess({ superAdmin: true, onlyAssignedContacts: true }),
    ).toBe(true)
  })
})
