import type { AdPerformanceReportFailure } from "../ads-analytics/ad-performance-report-schema"
import type { EntityRecommendationsResult, EntityStatusCode } from "./schema"

export type RefusedCode = { code: EntityStatusCode; retryAfterSeconds?: number }

/** What a failed network read means for the ids it was about (shared by every network whose reads fail with a report failure). */
export function codeOfReportFailure(
  failure: AdPerformanceReportFailure,
): RefusedCode {
  switch (failure.state) {
    case "notConnected":
      return { code: "notConnected" }
    case "reconnectRequired":
      return { code: "reconnectRequired" }
    case "adAccountNotFound":
      return { code: "permissionMissing" }
    case "tooLarge":
      return { code: "inventoryUnavailable" }
    case "unavailable":
      return failure.reason === "appThrottled" ||
        failure.reason === "accountThrottled" ||
        failure.reason === "rateLimited"
        ? {
            code: "throttled",
            ...(failure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: failure.retryAfterSeconds }),
          }
        : { code: "providerUnavailable" }
    default:
      return { code: "providerUnavailable" }
  }
}

/** A recommendations answer for an id whose level the network has no advice for. */
export const notSupported = (id: string): EntityRecommendationsResult => ({
  id,
  adAccountId: null,
  state: "rejected",
  code: "notSupported",
  recommendations: [],
})
