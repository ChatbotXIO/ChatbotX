import { describe, expect, test } from "vitest"
import { disabledReasonFor } from "@/features/conversions/lib/access"
import { makeConversionsAccess } from "./helpers/conversions-access"

describe("disabledReasonFor an import", () => {
  test("a member who reaches every contact may import", () => {
    expect(disabledReasonFor(makeConversionsAccess(), "import")).toBeNull()
  })

  test("a member limited to some contacts is told so, not that they lack the permission", () => {
    expect(
      disabledReasonFor(
        makeConversionsAccess({ mustPickContact: true }),
        "import",
      ),
    ).toBe("limitedContacts")
    expect(
      disabledReasonFor(
        makeConversionsAccess({ mustPickContact: true }),
        "write",
      ),
    ).toBeNull()
  })

  test("no conversions permission or an expired trial comes first", () => {
    expect(
      disabledReasonFor(
        makeConversionsAccess({ canSend: false, mustPickContact: true }),
        "import",
      ),
    ).toBe("noPermission")
    expect(
      disabledReasonFor(
        makeConversionsAccess({ isExpired: true, mustPickContact: true }),
        "import",
      ),
    ).toBe("expired")
  })

  test("stopping an import is still allowed on an expired trial", () => {
    expect(
      disabledReasonFor(makeConversionsAccess({ isExpired: true }), "remove"),
    ).toBeNull()
  })
})
