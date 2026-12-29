import type {
  AdsLeadRoute,
  LeadReceiptScope,
} from "@chatbotx.io/database/partials"
import {
  judgeRouteOwnership,
  type RouteAuthority,
  type RouteBinding,
} from "../webhook-route/route-ownership"

/** What ingress stamps on a delivery: the authenticated route's authority, tied to the Page it was judged against. */
export const buildLeadReceiptScope = (
  binding: Pick<RouteBinding, "workspaceId" | "integrationId">,
  route: RouteAuthority,
  routeFamily: string,
): LeadReceiptScope => ({
  workspaceId: binding.workspaceId,
  integrationId: binding.integrationId,
  ...route,
  routeFamily,
  stampedAt: new Date().toISOString(),
})

/**
 * Whether a stamped delivery no longer fits the Page's current binding: the Page moved to
 * another workspace or integration, or the stamped route is not (or no longer) allowed to speak
 * for it. Such a job must not be fetched or processed.
 */
export const leadReceiptScopeMismatch = (
  scope: LeadReceiptScope,
  current: RouteBinding,
): boolean =>
  scope.workspaceId !== current.workspaceId ||
  scope.integrationId !== current.integrationId ||
  judgeRouteOwnership(scope, current) !== "authorised"

/** The route a receipt keeps so the scanner can resume it without the original job. */
export const buildLeadRoute = (job: {
  integrationType: string
  integrationIdentifier: string
  formId: string
  adgroupId?: string
  receiptScope?: LeadReceiptScope
}): AdsLeadRoute => ({
  ...(job.receiptScope
    ? { receiptScope: job.receiptScope }
    : { scopeUnstamped: true }),
  integrationType: job.integrationType,
  integrationIdentifier: job.integrationIdentifier,
  pageId: job.integrationIdentifier,
  formId: job.formId,
  ...(job.adgroupId ? { adgroupId: job.adgroupId } : {}),
})
