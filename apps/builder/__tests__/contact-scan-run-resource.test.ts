import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, test } from "vitest"
import { LIMITED_COVERAGE_ERROR } from "@/features/contact-scan/lib/constants"
import {
  contactScanRunPublicResource,
  getContactScanStatusResponse,
  listContactScansPublicResponse,
} from "@/features/contact-scan/schema/public"
import {
  contactScanRunResource,
  getContactScanStatusResponse as privateStatusResponse,
} from "@/features/contact-scan/schema/query"

const CHECKPOINT = {
  v: 1,
  discoveryRequests: 3,
  batch: { pageNumber: 2, items: [{ conversationId: "c1" }] },
}

const runFields = {
  id: "100",
  status: "partial" as const,
  scanFromAt: new Date("2026-01-01T00:00:00Z"),
  createdAt: new Date("2026-01-02T00:00:00Z"),
  startedAt: new Date("2026-01-02T00:00:01Z"),
  finishedAt: new Date("2026-01-02T01:00:00Z"),
  importedContactCount: 40,
  currentScan: 40,
  currentError: LIMITED_COVERAGE_ERROR,
  phoneFilledCount: 12,
  emailFilledCount: 3,
  limitedCoverageCount: 5,
}

describe("the run resource of the scan status and history", () => {
  test("carries the filled and limited counts", () => {
    expect(contactScanRunResource.parse(runFields)).toMatchObject({
      phoneFilledCount: 12,
      emailFilledCount: 3,
      limitedCoverageCount: 5,
    })
  })

  test("a scan made before the counters existed has them as null, not zero", () => {
    const parsed = contactScanRunResource.parse({
      ...runFields,
      phoneFilledCount: null,
      emailFilledCount: null,
      limitedCoverageCount: null,
    })

    expect(parsed.phoneFilledCount).toBeNull()
    expect(parsed.emailFilledCount).toBeNull()
    expect(parsed.limitedCoverageCount).toBeNull()
  })

  test("a counter is required: a response that forgot it is refused, not shown as 0", () => {
    const { phoneFilledCount: _omitted, ...withoutPhone } = runFields

    expect(contactScanRunResource.safeParse(withoutPhone).success).toBe(false)
  })

  test("never returns the checkpoint, whatever the row carries", () => {
    const row = {
      ...runFields,
      channel: "messenger",
      requestedByUserId: null,
      progressCheckpoint: CHECKPOINT,
    }

    expect(contactScanRunResource.parse(row)).not.toHaveProperty(
      "progressCheckpoint",
    )
    expect(contactScanRunPublicResource.parse(row)).not.toHaveProperty(
      "progressCheckpoint",
    )
    const status = {
      status: "partial" as const,
      latest: row,
      availability: { canScan: true as const },
    }
    expect(privateStatusResponse.parse(status).latest).not.toHaveProperty(
      "progressCheckpoint",
    )
    expect(
      getContactScanStatusResponse.parse(status).latest,
    ).not.toHaveProperty("progressCheckpoint")
  })
})

describe("the public scan list", () => {
  test("rows carry the three counters and never the checkpoint", () => {
    const parsed = listContactScansPublicResponse.parse({
      data: [
        {
          ...runFields,
          channel: "messenger",
          requestedByUserId: null,
          progressCheckpoint: CHECKPOINT,
        },
      ],
      pageCount: 1,
    })

    expect(parsed.data[0]).toMatchObject({
      phoneFilledCount: 12,
      emailFilledCount: 3,
      limitedCoverageCount: 5,
    })
    expect(parsed.data[0]).not.toHaveProperty("progressCheckpoint")
  })
})

describe("the counters' documentation", () => {
  test("each counter says what it counts and what null means", () => {
    for (const name of [
      "phoneFilledCount",
      "emailFilledCount",
      "limitedCoverageCount",
    ] as const) {
      const description = contactScanRunResource.shape[name].description
      expect(description, name).toContain("`null`")
    }
    expect(contactScanRunResource.shape.phoneFilledCount.description).toContain(
      "never replaced",
    )
  })
})

describe("the limited-coverage sentinel", () => {
  test("the client copy of it is the one the scan engine writes", () => {
    // Read as text: importing the business package would pull the database
    // client into a client-side test, which is the reason the value is copied.
    const businessConstants = readFileSync(
      resolve(
        process.cwd(),
        "../../packages/business/src/contact-scan/constants.ts",
      ),
      "utf8",
    )

    expect(businessConstants).toContain(
      `limitedCoverage: "${LIMITED_COVERAGE_ERROR}"`,
    )
  })
})
