import { acceptLeadgenAtIngress } from "@chatbotx.io/business/ads-lead/ingress"
import { buildLeadReceiptScope } from "@chatbotx.io/business/ads-lead/receipt-scope"
import { SdkException } from "@chatbotx.io/sdk"
import type {
  IntegrationJobData,
  IntegrationJobProcessLeadgen,
} from "@chatbotx.io/worker-config"
import { logger } from "@/lib/log"
import {
  isOwnedRouteScope,
  judgeDeliveryRoute,
  toRouteAuthority,
  type WebhookRoute,
} from "@/lib/route-ownership"

/** What the route's ownership of the Page makes of a lead delivery. */
type LeadgenIngressVerdict =
  /** The route may not speak for the Page: nothing is stored or queued. */
  | { kind: "drop" }
  /** Nothing can be attributed (no route scope, a Page that does not resolve): queued as it is. */
  | { kind: "unattributed"; job: IntegrationJobData }
  /** The Page stored no app id: nothing proves who accepted it, so it is quarantined. */
  | { kind: "unverifiable"; job: IntegrationJobData; workspaceId: string }
  /** The route owns the Page: the job carries its stamp. */
  | { kind: "vouched"; job: IntegrationJobData; workspaceId: string }

const judgeLeadgenIngress = async (
  job: IntegrationJobData,
  routeScope: WebhookRoute,
): Promise<LeadgenIngressVerdict> => {
  const leadJob = job as IntegrationJobProcessLeadgen
  if (routeScope.kind === "manualIntegration") {
    // A manual route names its workspace but vouches for no app: stored quarantined, never processed from the job.
    return {
      kind: "unverifiable",
      job,
      workspaceId: routeScope.workspaceId,
    }
  }
  if (!isOwnedRouteScope(routeScope)) {
    return { kind: "unattributed", job }
  }
  const route = toRouteAuthority(routeScope)
  const judgement = await judgeDeliveryRoute(route, leadJob.data)
  if (!judgement) {
    return { kind: "unattributed", job }
  }
  if (judgement.verdict === "unverifiable") {
    return {
      kind: "unverifiable",
      job,
      workspaceId: judgement.binding.workspaceId,
    }
  }
  if (judgement.verdict === "foreign") {
    logger.warn(
      {
        integrationType: leadJob.data.integrationType,
        integrationIdentifier: leadJob.data.integrationIdentifier,
        routeFamily: routeScope.kind,
        routeAppId: route.appId,
        routeOwnerId: route.ownerUserId,
        workspaceId: judgement.binding.workspaceId,
      },
      "Lead delivery dropped: its route does not own the Page",
    )
    return { kind: "drop" }
  }
  const receiptScope = buildLeadReceiptScope(
    judgement.binding,
    route,
    routeScope.kind,
  )
  return {
    kind: "vouched",
    job: { ...leadJob, data: { ...leadJob.data, receiptScope } },
    workspaceId: judgement.binding.workspaceId,
  }
}

/**
 * Routes a lead delivery at ingress after checking that the route that authenticated it may
 * speak for the Page it names (the Page's app must be the route's app, and the route's owner
 * must own the Page's workspace or its tenant; the platform route speaks for root-tenant
 * workspaces):
 * - a route of another app or owner is dropped (`null`, never stored);
 * - with the receipts engine on, the delivery is stored as a receipt (vouched) or a quarantined
 *   row (the Page stored no app id) before the vendor is answered, and `null` is returned; a
 *   storage failure throws a 503 so the vendor redelivers;
 * - otherwise the job to queue for the first processor is returned: stamped when vouched,
 *   unstamped when it cannot be attributed (the worker quarantines it, never processing it from
 *   the job).
 */
export const routeLeadgenDelivery = async (
  job: IntegrationJobData,
  routeScope: WebhookRoute,
): Promise<IntegrationJobData | null> =>
  await asRetryableLeadgenFailure(async () => {
    const verdict = await judgeLeadgenIngress(job, routeScope)
    if (verdict.kind === "drop") {
      return null
    }
    if (verdict.kind === "unattributed") {
      return verdict.job
    }
    const result = await acceptLeadgenAtIngress({
      workspaceId: verdict.workspaceId,
      data: (verdict.job as IntegrationJobProcessLeadgen).data,
      state: verdict.kind === "vouched" ? "received" : "quarantined",
    })
    return result.kind === "legacy" ? verdict.job : null
  })

/**
 * Runs a step of the lead delivery path (ownership reads, the receipt insert) and turns any
 * failure into a 503, so the vendor redelivers a lead that was not yet stored instead of
 * getting a 400 it never retries.
 */
export const asRetryableLeadgenFailure = async <T>(
  step: () => Promise<T>,
): Promise<T> => {
  try {
    return await step()
  } catch (err) {
    if (err instanceof SdkException) {
      throw err
    }
    logger.error({ err }, "Lead delivery could not be stored")
    throw new SdkException(
      "The lead could not be stored, try again",
      "leadReceiptStorageFailed",
      503,
    )
  }
}
