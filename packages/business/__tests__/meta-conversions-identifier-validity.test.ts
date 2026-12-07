// @vitest-environment node

import { describe, expect, test } from "vitest"
import { hashCustomerIdentifiers } from "../src/meta-conversions/hash-user-data"
import {
  isValidCapiEmail,
  isValidCapiPhone,
} from "../src/meta-conversions/identifier-validity"

describe("the customer identifier rule shared by the server and the browser", () => {
  test.each([
    ["a@b.co", true],
    ["  Name.Last@Example.COM ", true],
    ["not-an-email", false],
    ["a@b", false],
    ["", false],
  ])("email %j is valid: %s", (email, valid) => {
    expect(isValidCapiEmail(email)).toBe(valid)
  })

  test.each([
    ["+14155550123", null, true],
    ["+84 912 345 678", null, true],
    ["0912345678", "VN", true],
    ["12", "VN", false],
    ["abc", "VN", false],
  ])("phone %j in %j is valid: %s", (phone, country, valid) => {
    expect(isValidCapiPhone(phone, country)).toBe(valid)
  })

  test("agrees with what the hashing keeps: a valid value hashes, an invalid one is dropped", async () => {
    const hashed = await hashCustomerIdentifiers({
      email: "a@b.co",
      phone: "+14155550123",
    })
    const dropped = await hashCustomerIdentifiers({
      email: "not-an-email",
      phone: "12",
    })

    expect(hashed.em).toHaveLength(1)
    expect(hashed.ph).toHaveLength(1)
    expect(dropped).toEqual({})
  })
})
