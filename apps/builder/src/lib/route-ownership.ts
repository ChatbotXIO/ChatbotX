import { webhookRouteService } from "@chatbotx.io/business"
import {
  judgeRouteOwnership,
  type RouteAuthority,
  type RouteBinding,
} from "@chatbotx.io/business/webhook-route/route-ownership"
import { IntegrationNotFoundError } from "@chatbotx.io/channel-registry/errors"
import { integrationService } from "@chatbotx.io/channel-registry/registry"
import type {
  IntegrationType,
  ProviderAccountRouteScope,
} from "@chatbotx.io/database/partials"
import type { ContextQueue } from "@chatbotx.io/sdk"
import { IntegrationJobAction } from "@chatbotx.io/worker-config"
import { logger } from "@/lib/log"

/** The channel account a delivery's job names: its integration type and the identifier its rows are looked up by. */
export type DeliveryRouting = {
  integrationIdentifier: string
  integrationType: string
}

/**
 * A webhook queue that also answers whether its route may speak for a channel account, for the
 * handlers that act on an account without going through the queue (WhatsApp call signaling).
 * An account that does not resolve is not owned.
 */
export type AccountScopedQueue = ContextQueue & {
  ownsAccount: (routing: DeliveryRouting) => Promise<boolean>
}

/** The routes that carry an app's identity: the platform app, or an owner's own app. */
type OwnedRouteScope = Extract<
  ProviderAccountRouteScope,
  { kind: "platform" | "credentialOwner" }
>

/**
 * A route whose delivery is authenticated by the account's own secret (TikTok signs with the
 * connected account's client secret), so it speaks for no shared app and has no ownership to
 * judge. Named explicitly so that a route with no scope at all can never mean "unguarded".
 */
export const ACCOUNT_BOUND_ROUTE = { kind: "accountBound" } as const
type AccountBoundRoute = typeof ACCOUNT_BOUND_ROUTE

/** Who a webhook route speaks for; every route states one. */
export type WebhookRoute = ProviderAccountRouteScope | AccountBoundRoute

export const isOwnedRouteScope = (
  route: WebhookRoute,
): route is OwnedRouteScope =>
  route.kind === "platform" || route.kind === "credentialOwner"

export const toRouteAuthority = (
  routeScope: OwnedRouteScope,
  alsoAppIds?: readonly string[],
): RouteAuthority => ({
  ownerUserId:
    routeScope.kind === "credentialOwner" ? routeScope.ownerId : null,
  appId: routeScope.appId,
  ...(alsoAppIds?.length ? { alsoAppIds } : {}),
})

/** The account a job names, whichever channel enqueued it; null when it names none. */
export const readDeliveryRouting = (
  payload: unknown,
): DeliveryRouting | null => {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("data" in payload) ||
    typeof payload.data !== "object" ||
    payload.data === null
  ) {
    return null
  }

  if (
    "integrationIdentifier" in payload.data &&
    typeof payload.data.integrationIdentifier === "string" &&
    "integrationType" in payload.data &&
    typeof payload.data.integrationType === "string"
  ) {
    return {
      integrationIdentifier: payload.data.integrationIdentifier,
      integrationType: payload.data.integrationType,
    }
  }

  // Messenger's marketing-message job names only the Page (`pageId`), the
  // identifier its Page rows are looked up by.
  if (
    "type" in payload &&
    payload.type === IntegrationJobAction.processMarketingMessageWebhook &&
    "pageId" in payload.data &&
    typeof payload.data.pageId === "string"
  ) {
    return {
      integrationIdentifier: payload.data.pageId,
      integrationType: "messenger",
    }
  }

  if (
    "phoneNumberId" in payload.data &&
    typeof payload.data.phoneNumberId === "string"
  ) {
    return {
      integrationIdentifier: payload.data.phoneNumberId,
      integrationType: "whatsapp",
    }
  }

  return null
}

/**
 * The account a delivery names and the verdict on whether the route that authenticated it may
 * speak for it; undefined when the account does not resolve (nothing to protect, and nothing
 * the worker can act on either). Any other failure is not swallowed.
 */
export type RouteJudgement = {
  binding: RouteBinding
  verdict: ReturnType<typeof judgeRouteOwnership>
}

export const judgeDeliveryRoute = async (
  route: RouteAuthority,
  routing: DeliveryRouting,
): Promise<RouteJudgement | undefined> => {
  try {
    const { inbox, integrationRow } =
      await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
        routing.integrationType as IntegrationType,
        routing.integrationIdentifier,
      )
    const binding = await webhookRouteService.resolveBinding({
      workspaceId: inbox.workspaceId,
      integrationId: integrationRow.id,
      auth: integrationRow.auth,
    })
    return binding
      ? {
          binding,
          verdict: judgeRouteOwnership(route, binding),
        }
      : undefined
  } catch (err) {
    if (err instanceof IntegrationNotFoundError) {
      return
    }
    throw err
  }
}

type AccountStanding = "owned" | "unresolved" | "foreign"

/**
 * Ingress check for a delivery that came through the platform route or an owner's custom-domain
 * route: a validly signed delivery proves its sender holds that app's secret, not that the
 * account it names was connected through that app. A route of another app or owner is dropped
 * (`false`) and never enqueued, so one reseller's app cannot drive another tenant's account.
 *
 * An account that stored no app id (connected before it was recorded) cannot be matched to an
 * app, but an owner's route is still dropped when it owns neither the workspace nor its tenant,
 * so what remains is the owner's own legacy account and the platform's: those are processed, with
 * a warning so they can be counted and reconnected.
 *
 * Verdicts are cached for the life of the guard (one webhook request), so a delivery that
 * batches many events for one account reads it once.
 */
export const createRouteOwnershipGuard = (
  routeScope: OwnedRouteScope,
  alsoAppIds?: readonly string[],
) => {
  const route = toRouteAuthority(routeScope, alsoAppIds)
  const standings = new Map<string, Promise<AccountStanding>>()

  const judge = async (routing: DeliveryRouting): Promise<AccountStanding> => {
    const judgement = await judgeDeliveryRoute(route, routing)
    if (!judgement) {
      return "unresolved"
    }
    if (judgement.verdict === "authorised") {
      return "owned"
    }
    const logFields = {
      ...routing,
      routeFamily: routeScope.kind,
      routeAppId: route.appId,
      routeOwnerId: route.ownerUserId,
      workspaceId: judgement.binding.workspaceId,
    }
    if (judgement.verdict === "unverifiable") {
      logger.warn(
        logFields,
        "Channel delivery accepted without an app match: the account stored no app id",
      )
      return "owned"
    }
    logger.warn(
      logFields,
      "Channel delivery dropped: its route does not own the account",
    )
    return "foreign"
  }

  const standingOf = (routing: DeliveryRouting): Promise<AccountStanding> => {
    const key = `${routing.integrationType}:${routing.integrationIdentifier}`
    const cached = standings.get(key)
    if (cached) {
      return cached
    }
    const standing = judge(routing)
    standings.set(key, standing)
    return standing
  }

  return {
    /** For a job to enqueue: only a foreign account is refused (an unresolved one has nothing the worker can act on). */
    allows: async (routing: DeliveryRouting): Promise<boolean> =>
      (await standingOf(routing)) !== "foreign",
    /** For a handler that acts on the account itself: an unresolved account is not owned. */
    owns: async (routing: DeliveryRouting): Promise<boolean> =>
      (await standingOf(routing)) === "owned",
  }
}
