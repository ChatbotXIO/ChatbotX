// @vitest-environment node

import {
  missingOptionalScopes,
  SYSTEM_USER_PERMISSION_GUIDE,
} from "@chatbotx.io/integration-messenger/scopes"
import { describe, expect, test } from "vitest"

describe("missingOptionalScopes", () => {
  test("lists the recommended and add-on permissions a token lacks, never the ones it grants", () => {
    const granted = [
      ...SYSTEM_USER_PERMISSION_GUIDE.required,
      "pages_manage_posts",
      "leads_retrieval",
    ]

    const missing = missingOptionalScopes(granted)

    expect(missing).toContain("pages_manage_engagement")
    expect(missing).toContain("catalog_management")
    expect(missing).not.toContain("pages_manage_posts")
    expect(missing).not.toContain("leads_retrieval")
  })

  test("a token that grants everything lacks nothing", () => {
    expect(
      missingOptionalScopes([
        ...SYSTEM_USER_PERMISSION_GUIDE.required,
        ...SYSTEM_USER_PERMISSION_GUIDE.recommended,
        ...SYSTEM_USER_PERMISSION_GUIDE.addOns,
      ]),
    ).toEqual([])
  })
})
