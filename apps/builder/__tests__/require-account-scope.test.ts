// @vitest-environment node

import { describe, expect, test } from "vitest"
import { assertAccountScope } from "@/lib/account-token/require-account-scope"

describe("assertAccountScope", () => {
  test("passes when the scope was issued", () => {
    expect(() =>
      assertAccountScope({ scopes: ["connect_links"] }, "connect_links"),
    ).not.toThrow()
  })

  test("refuses a token issued only a different scope", () => {
    expect(() =>
      assertAccountScope({ scopes: ["workspaces:provision"] }, "connect_links"),
    ).toThrow("not authorized for the 'connect_links' scope")
  })

  test("refuses an empty scope list and a missing token", () => {
    expect(() => assertAccountScope({ scopes: [] }, "workspace_data")).toThrow()
    expect(() => assertAccountScope(undefined, "workspace_data")).toThrow()
  })

  test("never treats workspace_data as implying another scope", () => {
    expect(() =>
      assertAccountScope({ scopes: ["workspace_data"] }, "workspaces:delete"),
    ).toThrow()
  })
})
