import type { AdPerformanceReportFailure } from "../ads-analytics/ad-performance-report-schema"
import { SwrExpectedFailureError } from "../swr-cache"

/** Thrown inside a cached fetch so a failed or incomplete read is never cached; carries what the caller answers. */
export class ReadFailureError extends SwrExpectedFailureError {
  failure: AdPerformanceReportFailure
  constructor(failure: AdPerformanceReportFailure) {
    super(`Ads network read failed: ${failure.state}`)
    this.failure = failure
  }
}
