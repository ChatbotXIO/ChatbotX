import { describe, expect, test } from "vitest"
import { deriveMetaCapiFailureReason } from "../src/conversions/failure"
import { metaCapiSweepErrors } from "../src/meta-conversions/failure-reason"

describe("deriveMetaCapiFailureReason", () => {
  test.each([
    ["pending", null, null],
    ["sending", null, null],
    ["sent", null, null],
    ["skipped_disconnected", null, "notConnected"],
    ["skipped_no_scope", null, "notConnected"],
    ["skipped_no_identity", null, "noClickId"],
    ["failed", null, "deliveryFailed"],
    ["failed", "invalid token", "deliveryFailed"],
    ["failed", "integrationNotFound", "notConnected"],
    ["failed", "contactInboxNotFound", "noClickId"],
    ["failed", "contactInboxWorkspaceMismatch", "noClickId"],
    ["failed", metaCapiSweepErrors.notConnected, "notConnected"],
    ["failed", metaCapiSweepErrors.noClickId, "noClickId"],
    ["failed", "expired", "deliveryFailed"],
    ["failed", metaCapiSweepErrors.expired, "expired"],
    ["failed", metaCapiSweepErrors.outcomeUnknown, "outcomeUnknown"],
  ] as const)("%s / %s -> %s", (capiStatus, capiError, expected) => {
    expect(deriveMetaCapiFailureReason({ capiStatus, capiError })).toBe(
      expected,
    )
  })
})
