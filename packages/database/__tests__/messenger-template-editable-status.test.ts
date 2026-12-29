import { describe, expect, test } from "vitest"
import { isEditableMessengerTemplateStatus } from "../src/partials/integration-messenger"

describe("isEditableMessengerTemplateStatus", () => {
  test.each([
    ["APPROVED", true],
    ["REJECTED", true],
    ["PAUSED", true],
    ["PENDING", false],
    ["DISABLED", false],
  ])("%s -> %s", (status, editable) => {
    expect(isEditableMessengerTemplateStatus(status)).toBe(editable)
  })
})
