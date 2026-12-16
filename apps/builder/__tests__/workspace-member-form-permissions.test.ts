import { describe, expect, test } from "vitest"
import { toFormPermissions } from "../src/features/workspace-members/helpers"

// A row stored before triggers / webhooks / conversions existed.
const legacy = {
  superAdmin: false,
  analytics: true,
  flows: false,
  contacts: true,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
}

describe("toFormPermissions", () => {
  test("a legacy super admin opens with every key on, so saving never writes the new keys false", () => {
    const form = toFormPermissions({ ...legacy, superAdmin: true })

    expect(Object.values(form).every(Boolean)).toBe(true)
  })

  test("a legacy regular member opens with the new keys off and the rest kept", () => {
    const form = toFormPermissions(legacy)

    expect(form).toMatchObject({
      analytics: true,
      triggers: false,
      webhooks: false,
      conversions: false,
    })
  })

  test("a stored row without ads opens with ads off, whatever analytics holds", () => {
    expect(toFormPermissions(legacy).analytics).toBe(true)
    expect(toFormPermissions(legacy).ads).toBe(false)
  })

  test("a stored ads value round-trips unchanged", () => {
    const stored = { ...legacy, analytics: true, ads: false }

    expect(toFormPermissions(stored).ads).toBe(false)
    expect(toFormPermissions(toFormPermissions(stored))).toEqual(
      toFormPermissions(stored),
    )
  })
})
