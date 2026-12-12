// @vitest-environment node
import { describe, expect, test } from "vitest"
import { assertMayWriteEmailAndPhone } from "../src/contact/email-phone-write-guard"

describe("assertMayWriteEmailAndPhone", () => {
  test("allows any write when the caller is not member-scoped or may view", () => {
    for (const canViewEmailAndPhone of [undefined, true]) {
      expect(() =>
        assertMayWriteEmailAndPhone({
          canViewEmailAndPhone,
          submitted: { email: "new@example.com", phoneNumber: "+8490000000" },
          mode: "update",
        }),
      ).not.toThrow()
    }
  })

  test("on update rejects any submitted key, even equal or empty", () => {
    for (const submitted of [
      { email: "new@example.com" },
      { phoneNumber: "+84900000000" },
      { email: "" },
      { email: "ada@example.com" },
      { phoneNumber: "" },
      { phoneNumber: null },
    ]) {
      expect(() =>
        assertMayWriteEmailAndPhone({
          canViewEmailAndPhone: false,
          submitted,
          mode: "update",
        }),
      ).toThrow(expect.objectContaining({ code: "emailAndPhoneForbidden" }))
    }
  })

  test("on update allows a submission that leaves both keys out", () => {
    expect(() =>
      assertMayWriteEmailAndPhone({
        canViewEmailAndPhone: false,
        submitted: {},
        mode: "update",
      }),
    ).not.toThrow()
  })

  test("on create rejects a non-empty value and allows empty ones", () => {
    expect(() =>
      assertMayWriteEmailAndPhone({
        canViewEmailAndPhone: false,
        submitted: { email: "new@example.com" },
        mode: "create",
      }),
    ).toThrow(expect.objectContaining({ code: "emailAndPhoneForbidden" }))
    expect(() =>
      assertMayWriteEmailAndPhone({
        canViewEmailAndPhone: false,
        submitted: { email: "", phoneNumber: null },
        mode: "create",
      }),
    ).not.toThrow()
  })
})
