// @vitest-environment node
import { describe, expect, test } from "vitest"
import { BROADCAST_AUDIENCE_PREVIEW_TOKEN_PATH } from "@/features/broadcasts/lib/api-paths"
import { CONTACTS_SEARCH_TOKEN_PATH } from "@/features/contacts/lib/api-paths"
import { IDEMPOTENCY_EXEMPT_PATHS } from "@/lib/idempotency/constants"

describe("idempotency read exemption", () => {
  test.each([
    BROADCAST_AUDIENCE_PREVIEW_TOKEN_PATH,
    CONTACTS_SEARCH_TOKEN_PATH,
  ])("%s is exempt, so a repeated key never replays stale rows", (path) => {
    expect(IDEMPOTENCY_EXEMPT_PATHS.has(path)).toBe(true)
  })

  test("a write route is never exempt", () => {
    expect(IDEMPOTENCY_EXEMPT_PATHS.has("/v1/broadcasts")).toBe(false)
    expect(IDEMPOTENCY_EXEMPT_PATHS.has("/v1/contacts/bulk/tags")).toBe(false)
  })
})
