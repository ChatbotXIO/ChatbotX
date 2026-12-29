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
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  listLeadSignalDestinationsErrors,
  listLeadSignalsErrors,
  retryLeadSignalErrors,
  setLeadSignalDestinationErrors,
  testLeadSignalDestinationErrors,
} from "../lib/lead-error-sets"

/** Reading signals: the reporting scope. Writing needs a full-access token (the workspace-token rule). */
const readTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

/**
 * `ads.listLeadSignals`, `ads.retryLeadSignal`, `ads.listLeadSignalDestinations`,
 * `ads.setLeadSignalDestination`, `ads.testLeadSignalDestination`: telling the ad network what
 * became of a lead (qualified, converted).
 */
export const adsLeadSignalsPublicRouter = {
  listLeadSignals: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-signals",
      summary: "List lead signals",
      description:
        "Lists what was or will be told to the ad networks about leads (one signal per lead and stage: `qualified`, `converted`), newest first. A status change waits 60 seconds before its signal is handed over, so a change made by mistake can be undone; going back to an earlier status takes a waiting signal back (`cancelled`), going forward keeps it. A stage is sent once per lead whatever the status does later. Pass `leadId` to get one lead's signals and, in `setup`, whether its ad account sends anything (a lead with no signal and no setup was never going to be sent). Test leads and conversation leads have no signals: a conversation lead's conversions go through Conversions.",
      tags: ["Ads"],
    })
    .input(listLeadSignalsInputSchema)
    .output(listLeadSignalsOutputSchema)
    .errors(listLeadSignalsErrors)
    .handler(({ context, input }) =>
      adsLeadSignalService.list({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  retryLeadSignal: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-signals/{signalId}/retry",
      summary: "Retry lead signal",
      description:
        "Tries a `failed` signal again after the cause was fixed (for Google Ads: reconnect the account, pick another action). A conversion Google already holds is redriven under the same id, so it never counts twice. A sent, waiting, skipped, expired or cancelled signal cannot be retried (409 `adsLeadSignalNotRetryable`). Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(retryLeadSignalInputSchema)
    .output(retryLeadSignalOutputSchema)
    .errors(retryLeadSignalErrors)
    .handler(({ context, input }) =>
      adsLeadSignalService.retry({
        workspaceId: context.workspace.id,
        signalId: input.signalId,
      }),
    ),

  listLeadSignalDestinations: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-signal-destinations",
      summary: "List lead status destinations",
      description:
        "Lists where lead status is sent: the connected Google Ads account with the stages it reports, the conversion actions it can receive and `needsSaveAgain` when the connected account changed since it was saved; and one entry per network that cannot send yet (Meta needs `crmDataset`, TikTok needs `leadManagementScope`), which refuses `ads.setLeadSignalDestination`.",
      tags: ["Ads"],
    })
    .output(listLeadSignalDestinationsOutputSchema)
    .errors(listLeadSignalDestinationsErrors)
    .handler(({ context }) =>
      adsLeadSignalDestinationService.list({
        workspaceId: context.workspace.id,
      }),
    ),

  setLeadSignalDestination: readTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ads/lead-signal-destinations",
      summary: "Set lead status destination",
      description:
        "Saves which stages one ad account reports and to which conversion action; it replaces what was saved and is safe to repeat. For Google Ads the account must be the connected one, `qualified` and `converted` need different actions, and the lead's click id decides the match (a lead without one is skipped). Only changes made after this are sent: leads already qualified are not. Signals waiting for a stage that is dropped here are taken back. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(setLeadSignalDestinationInputSchema)
    .output(leadSignalDestinationSchema)
    .errors(setLeadSignalDestinationErrors)
    .handler(({ context, input }) =>
      adsLeadSignalDestinationService.set({
        ...input,
        workspaceId: context.workspace.id,
        userId: null,
      }),
    ),

  testLeadSignalDestination: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-signal-destinations/test",
      summary: "Test lead status destination",
      description:
        "Asks Google to check the saved action of a stage with a click, without recording a conversion. The click is `clickId` or the one of the account's latest lead (409 `adsLeadSignalNoClickToTest` when there is none). `ok: false` carries a code (`accountNotReady`, `needsReauth`, `legacyUploadNotAllowed`, `consentInvalid`, `rejected`). It checks the setup; Google still processes a real conversion later. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(testLeadSignalDestinationInputSchema)
    .output(testLeadSignalDestinationOutputSchema)
    .errors(testLeadSignalDestinationErrors)
    .handler(({ context, input }) =>
      adsLeadSignalDestinationService.test({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
