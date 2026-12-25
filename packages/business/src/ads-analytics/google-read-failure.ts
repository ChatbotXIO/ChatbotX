import {
  classifyGoogleAdsFailure,
  GoogleAdsException,
} from "@chatbotx.io/integration-google-ads"
import { AuthRefreshException, isTerminalAuthFailure } from "@chatbotx.io/sdk"
import { logger } from "../logger"
import type { AdPerformanceReportFailure } from "./ad-performance-report-schema"

/** Google answered that the project's daily operations are used up: try again in an hour. */
const GOOGLE_THROTTLED_RETRY_SECONDS = 60 * 60

/**
 * What a failed Google Ads report read means for the report, or undefined for
 * an error nobody planned for (the coalescer turns it into `unavailable`).
 * Causes only the platform admin can fix (developer token, Cloud project) are
 * temporary from the customer's side: logged, never shown as a reconnect.
 */
export function failureOfGoogleRead(
  error: unknown,
): AdPerformanceReportFailure | undefined {
  if (isTerminalAuthFailure(error)) {
    return { state: "reconnectRequired" }
  }
  // A refresh that ran out of transient retries: try again later, never a reconnect.
  if (error instanceof AuthRefreshException) {
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  if (!(error instanceof GoogleAdsException)) {
    return
  }
  if (
    error.httpStatusCode === 429 ||
    error.apiStatus === "RESOURCE_EXHAUSTED"
  ) {
    return {
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: GOOGLE_THROTTLED_RETRY_SECONDS,
    }
  }
  const cause = classifyGoogleAdsFailure(error)
  if (cause === "credentials_invalid" || cause === "scope_missing") {
    return { state: "reconnectRequired" }
  }
  if (cause === "permission_denied" || cause === "no_ads_account") {
    return { state: "adAccountNotFound" }
  }
  if (cause) {
    logger.warn({ cause }, "Google Ads report cannot be read")
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  return
}
