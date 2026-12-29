import { adsLeadSignalDestinationService } from "@chatbotx.io/business/ads-lead-signal/destinations"
import {
  leadSignalDestinationSchema,
  listLeadSignalDestinationsOutputSchema,
  listLeadSignalsInputSchema,
  listLeadSignalsOutputSchema,
  retryLeadSignalInputSchema,
  retryLeadSignalOutputSchema,
  setLeadSignalDestinationInputSchema,
  testLeadSignalDestinationInputSchema,
  testLeadSignalDestinationOutputSchema,
} from "@chatbotx.io/business/ads-lead-signal/schema"
import { adsLeadSignalService } from "@chatbotx.io/business/ads-lead-signal/service"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { hasLeadDataAccess } from "@/lib/auth/permission-routes"
import {
  workspaceAccessMiddleware,
  workspaceAuthorizedMidddleware,
  workspaceConversionsReadMiddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  listLeadSignalDestinationsErrors,
  listLeadSignalsErrors,
  retryLeadSignalErrors,
  setLeadSignalDestinationErrors,
  testLeadSignalDestinationErrors,
} from "../lib/lead-error-sets"

type WorkspaceInput = { workspaceId: string }
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/** A signal names a lead, its stage and its value: it needs the same access as the lead (`hasLeadDataAccess`), not only `ads`. */
const workspaceLeadDataMiddleware = workspaceAccessMiddleware(hasLeadDataAccess)

/**
 * Builder twins of the lead signal procedures in `public-lead-signals.ts`: the same service
 * calls. Signals need the same access as the leads (`hasLeadDataAccess`); the destinations are part of Conversions, so they
 * follow its permissions (read to list, `conversions` to change).
 */
export const adsLeadSignalsAPI = {
  listLeadSignals: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-signals",
      summary: "List lead signals",
      tags: ["Ads"],
    })
    .input(listLeadSignalsInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(listLeadSignalsOutputSchema)
    .errors(listLeadSignalsErrors)
    .handler(({ input }) => adsLeadSignalService.list(input)),

  retryLeadSignal: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-signals/{signalId}/retry",
      summary: "Retry lead signal",
      tags: ["Ads"],
    })
    .input(retryLeadSignalInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(retryLeadSignalOutputSchema)
    .errors(retryLeadSignalErrors)
    .handler(({ input }) => adsLeadSignalService.retry(input)),

  listLeadSignalDestinations: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-signal-destinations",
      summary: "List lead status destinations",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceConversionsReadMiddleware, workspaceIdOf)
    .output(listLeadSignalDestinationsOutputSchema)
    .errors(listLeadSignalDestinationsErrors)
    .handler(({ input }) => adsLeadSignalDestinationService.list(input)),

  setLeadSignalDestination: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ads/lead-signal-destinations",
      summary: "Set lead status destination",
      tags: ["Ads"],
    })
    .input(
      setLeadSignalDestinationInputSchema.extend(withWorkspaceIdSchema.shape),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("conversions"), workspaceIdOf)
    .output(leadSignalDestinationSchema)
    .errors(setLeadSignalDestinationErrors)
    .handler(({ context, input }) =>
      adsLeadSignalDestinationService.set({
        ...input,
        userId: context.user.id,
      }),
    ),

  testLeadSignalDestination: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-signal-destinations/test",
      summary: "Test lead status destination",
      tags: ["Ads"],
    })
    .input(
      testLeadSignalDestinationInputSchema.extend(withWorkspaceIdSchema.shape),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("conversions"), workspaceIdOf)
    .output(testLeadSignalDestinationOutputSchema)
    .errors(testLeadSignalDestinationErrors)
    .handler(({ input }) => adsLeadSignalDestinationService.test(input)),
}
