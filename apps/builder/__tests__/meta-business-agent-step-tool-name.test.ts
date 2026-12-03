import { describe, expect, test } from "vitest"
import { readableStepToolName } from "@/features/meta-business-agent/lib/step-tool-name"

describe("readableStepToolName", () => {
  test.each([
    ["integration_1376087872261729_echo_api__echo_get", "echo_api › echo_get"],
    [
      "integration_42_store_catalog__search_products",
      "store_catalog › search_products",
    ],
    ["integration_7_shop__get_order_by_id", "shop › get_order_by_id"],
  ])("%s reads as %s", (raw, expected) => {
    expect(readableStepToolName(raw)).toBe(expected)
  })

  test.each([
    "search_products",
    "integration_abc_shop__get",
    "integration_1__get",
    "integration_1_shop__",
    "",
  ])("%j is not in Meta's format and is shown as is", (raw) => {
    expect(readableStepToolName(raw)).toBe(raw)
  })
})
