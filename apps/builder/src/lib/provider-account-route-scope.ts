import { messageStatusBranchService } from "@chatbotx.io/business"
import type { ProviderAccountRouteScope } from "@chatbotx.io/database/partials"
import type { ContextQueue } from "@chatbotx.io/sdk"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
  type IntegrationJobData,
  type IntegrationJobMessageStatus,
  type IntegrationJobProviderAccountEvent,
} from "@chatbotx.io/worker-config"
import { routeLeadgenDelivery } from "@/lib/lead-receipt-stamp"
import { logger } from "@/lib/log"
import {
  type AccountScopedQueue,
  createRouteOwnershipGuard,
  isOwnedRouteScope,
  readDeliveryRouting,
  type WebhookRoute,
} from "@/lib/route-ownership"

/**
 * Meta sends the same `account_update` to every app subscribed to a WABA, so
 * the platform route, a reseller's route and a manual route all enqueue the
 * same event. The job id therefore carries the route, or the second route's
 * job would be dropped as a duplicate of the first. BullMQ rejects `:`.
 */
const routeScopeKey = (routeScope: ProviderAccountRouteScope): string => {
  switch (routeScope.kind) {
    case "platform":
      return "platform"
    case "credentialOwner":
      return `owner-${routeScope.ownerId}`
    case "manualIntegration":
      return `manual-${routeScope.integrationId}`
    default: {
      const _exhaustive: never = routeScope
      return _exhaustive
    }
  }
}

const toSafeJobIdSegment = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._-]/g, "_")

type AddArgs = Parameters<ContextQueue["add"]>

/**
 * Ingress-time facts a job needs for queue routing, stamped by the app layer
 * (never by a channel integration). A status is flagged when it runs a branch
 * that continues a flow, which keeps it on `integration`; any other status is
 * bookkeeping and is routed to `low`.
 */
const ingressJobStampers: Partial<
  Record<
    AddArgs[0],
    (
      job: IntegrationJobData,
      route: WebhookRoute,
    ) => Promise<IntegrationJobData | null>
  >
> = {
  [IntegrationJobAction.messageStatus]: async (job) => {
    const statusJob = job as IntegrationJobMessageStatus
    const continuesFlow = await messageStatusBranchService.continuesFlow({
      channel: statusJob.data.integrationType,
      providerMessageId: statusJob.data.payload.messageId,
      status: statusJob.data.payload.status,
    })
    return { ...statusJob, data: { ...statusJob.data, continuesFlow } }
  },
}

/**
 * Adds a job to the integration queue. A provider account event names a
 * WABA/page-level account, not a phone number, so it carries no inbox
 * identifier to authorise against: the route that authenticated the delivery
 * stamps who it speaks for (and puts itself in the job id), and the worker only
 * touches connections inside that scope. A route bound to its own account
 * speaks for no app, so it has no such event to deliver and one is dropped
 * loudly rather than half applied.
 * Every other job is enqueued as-is, after any ingress stamp that its routing
 * depends on (`ingressJobStampers`, which may drop it); `enqueueIntegrationJob` then picks the queue.
 */
export const addRouteScopedJob = async (
  name: AddArgs[0],
  payload: AddArgs[1],
  options: AddArgs[2],
  route: WebhookRoute,
) => {
  if (name === IntegrationJobAction.processLeadgen) {
    // Stored as a receipt, queued for the first processor, or dropped: a route that does not own the Page stores nothing.
    const toQueue = await routeLeadgenDelivery(payload, route)
    return toQueue ? await enqueueIntegrationJob(toQueue, options) : undefined
  }
  if (name !== IntegrationJobAction.providerAccountEvent) {
    const stamp = ingressJobStampers[name]
    const stamped = stamp ? await stamp(payload, route) : payload
    // A stamper returns null for a delivery its route may not make: nothing is enqueued.
    return stamped ? await enqueueIntegrationJob(stamped, options) : undefined
  }
  if (route.kind === "accountBound") {
    logger.error(
      { name },
      "Provider account event dropped: an account-bound route speaks for no app",
    )
    return
  }
  const routeScope = route

  // `name` identifies the job type, so the payload is the account event job.
  const job = payload as IntegrationJobProviderAccountEvent
  return await enqueueIntegrationJob(
    { ...job, data: { ...job.data, routeScope } },
    options?.jobId
      ? {
          ...options,
          jobId: `${options.jobId}-${toSafeJobIdSegment(routeScopeKey(routeScope))}`,
        }
      : options,
  )
}

/**
 * The integration queue of a webhook route. Provider account events are scoped to the route;
 * leadgen is judged and stamped by its own ingress stamp; on the platform and owner routes every
 * other job names a channel account and is enqueued only when the route may speak for it
 * (`createRouteOwnershipGuard`). A job that names no account has nothing to judge, so it is
 * dropped. A manual or account-bound route authenticates its own account, so its jobs pass.
 */
export const createRouteScopedQueue = (
  route: WebhookRoute,
  /** Other apps the route's credential also verifies. */
  alsoAppIds?: readonly string[],
): AccountScopedQueue => {
  const guard = isOwnedRouteScope(route)
    ? createRouteOwnershipGuard(route, alsoAppIds)
    : undefined
  return {
    ownsAccount: async (routing) => (guard ? await guard.owns(routing) : true),
    add: async (name, payload, options) => {
      if (
        guard &&
        name !== IntegrationJobAction.providerAccountEvent &&
        name !== IntegrationJobAction.processLeadgen
      ) {
        const routing = readDeliveryRouting(payload)
        if (!routing) {
          logger.error(
            { name, routeFamily: route.kind },
            "Channel delivery dropped: the job names no account to judge its route against",
          )
          return
        }
        if (!(await guard.allows(routing))) {
          return
        }
      }
      return await addRouteScopedJob(name, payload, options, route)
    },
  }
}
