import type { ReportingAccountStatus } from "./reporting-schema"

// https://developers.facebook.com/docs/marketing-api/reference/ad-account/ (201/202 are filter values only); anything else is "other".
export const ACCOUNT_STATUS_BY_PROVIDER_CODE: Readonly<
  Record<number, ReportingAccountStatus>
> = {
  1: "active",
  2: "disabled",
  3: "unsettled",
  7: "pendingReview",
  8: "pendingSettlement",
  9: "inGracePeriod",
  100: "pendingClosure",
  101: "closed",
}
