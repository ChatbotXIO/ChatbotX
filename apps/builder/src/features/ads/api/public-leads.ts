import { facebookLeadAdsLeadService } from "@chatbotx.io/business"
import { adsLeadExportService } from "@chatbotx.io/business/ads-lead/export"
import { adsLeadService } from "@chatbotx.io/business/ads-lead/leads"
import {
  closeLeadOutputSchema,
  createLeadExportInputSchema,
  createLeadFromContactInputSchema,
  createLeadFromContactOutputSchema,
  createLeadWebhookEndpointInputSchema,
  deleteLeadWebhookEndpointOutputSchema,
  discardQuarantinedLeadInputSchema,
  discardQuarantinedLeadOutputSchema,
  downloadLeadExportOutputSchema,
  eraseContactLeadsInputSchema,
  eraseContactLeadsOutputSchema,
  eraseLeadOutputSchema,
  getLeadExportInputSchema,
  getLeadInputSchema,
  leadChangeResultSchema,
  leadDetailSchema,
  leadExportSchema,
  leadWebhookEndpointInputSchema,
  leadWebhookEndpointWithKeySchema,
  listLeadsInputSchema,
  listLeadsOutputSchema,
  listLeadWebhookEndpointsOutputSchema,
  recoverLeadsInputSchema,
  recoverLeadsOutputSchema,
  setLeadStatusInputSchema,
  setLeadValueInputSchema,
} from "@chatbotx.io/business/ads-lead/schema"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  changeLeadErrors,
  changeLeadWebhookEndpointErrors,
  closeLeadErrors,
  createLeadFromContactErrors,
  createLeadWebhookEndpointErrors,
  discardQuarantinedLeadErrors,
  eraseLeadErrors,
  exportLeadsErrors,
  getLeadErrors,
  listLeadsErrors,
  listLeadWebhookEndpointsErrors,
  readLeadExportErrors,
  recoverLeadsErrors,
} from "../lib/lead-error-sets"
import { leadWebhookEndpoints } from "../lib/lead-webhook-endpoints"
import { recoverLeadsOfWorkspace } from "../lib/recover-leads"

/** Reading leads: the reporting scope. Writing needs a full-access token (the workspace-token rule). */
const readTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

/**
 * A lead's answers and CSV exports are contact personal data: they need the
 * `contacts` scope on top of `ads`; read-only tokens still work for reads, as for contacts.
 */
const leadDataTokenAuthAPI = workspaceTokenAuthAPIForScope("ads", ["contacts"])
const NEEDS_CONTACTS_SCOPE = " Needs the `ads` and `contacts` scopes."

/** Dropping a lead is administration: its own scope, so a reporting token cannot. */
const adminTokenAuthAPI = workspaceTokenAuthAPIForScope("adsAdmin")

const actorOf = (context: {
  apiToken?: { id: string }
}): { scope: string; userId: null; via: "api" } => ({
  scope: `token:${context.apiToken?.id ?? "unknown"}`,
  userId: null,
  via: "api",
})

const WORKSPACE_WIDE =
  " Tokens are workspace-wide: every lead of the workspace is visible, whoever owns the contact."

/** `ads.listLeads`, `ads.getLead`, status, value, conversation leads, export, erase, recover, `ads.discardQuarantinedLead`. */
export const adsLeadsPublicRouter = {
  listLeads: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/leads",
      summary: "List leads",
      description: `Lists the workspace's leads (form leads and conversation leads), newest first by the lead's own time; a lead that is still being read from the network comes last. Pass \`nextCursor\` back as \`cursor\` for the next page; a page is a live view, so a lead that finishes processing between two pages can move. Test leads are left out unless \`isTest\` is true. Answers are not in the list: call \`ads.getLead\`. Until the workspace's old leads are prepared the answer is a 409 \`adsLeadsBackfillPending\`; try again later.${WORKSPACE_WIDE}`,
      tags: ["Ads"],
    })
    .input(listLeadsInputSchema)
    .output(listLeadsOutputSchema)
    .errors(listLeadsErrors)
    .handler(({ context, input }) => {
      const { limit, cursor, ...filters } = input
      return adsLeadService.list({
        workspaceId: context.workspace.id,
        limit,
        cursor,
        filters,
      })
    }),

  listLeadWebhookEndpoints: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-webhook-endpoints",
      summary: "List lead form addresses",
      description:
        "Lists the addresses Google Ads lead forms deliver leads to (one per Google Ads account): the URL to paste into the lead form, the last characters of its key, and when Google last delivered a lead and a test lead. The key itself is never returned here.",
      tags: ["Ads"],
    })
    .output(listLeadWebhookEndpointsOutputSchema)
    .errors(listLeadWebhookEndpointsErrors)
    .handler(({ context }) =>
      leadWebhookEndpoints.list({
        workspaceId: context.workspace.id,
        ownerId: context.workspace.ownerId,
      }),
    ),

  createLeadWebhookEndpoint: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-webhook-endpoints",
      summary: "Create lead form address",
      description:
        "Makes the address Google Ads lead forms deliver to, for the workspace's connected Google Ads account, and returns its URL and its key. The key is shown only in this answer: paste the URL and the key into the lead form's webhook settings in Google Ads, press \"Send test data\", then call `ads.listLeads` with `isTest` true to see the test lead. One address per account (409 `adsLeadEndpointExists`; rotate its key instead); 409 `adsLeadGoogleNotConnected` without a connected Google Ads account. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(createLeadWebhookEndpointInputSchema)
    .output(leadWebhookEndpointWithKeySchema)
    .errors(createLeadWebhookEndpointErrors)
    .handler(({ context }) =>
      leadWebhookEndpoints.create({
        workspaceId: context.workspace.id,
        ownerId: context.workspace.ownerId,
      }),
    ),

  rotateLeadWebhookEndpointKey: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-webhook-endpoints/{endpointId}/rotate-key",
      summary: "Rotate lead form key",
      description:
        "Makes a new key for the address and returns it once. The URL stays the same, so paste only the new key into the lead forms in Google Ads. The previous key keeps working for 24 hours so leads delivered meanwhile are not lost. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(leadWebhookEndpointInputSchema)
    .output(leadWebhookEndpointWithKeySchema)
    .errors(changeLeadWebhookEndpointErrors)
    .handler(({ context, input }) =>
      leadWebhookEndpoints.rotateKey({
        workspaceId: context.workspace.id,
        ownerId: context.workspace.ownerId,
        endpointId: input.endpointId,
      }),
    ),

  deleteLeadWebhookEndpoint: readTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/lead-webhook-endpoints/{endpointId}",
      summary: "Delete lead form address",
      description:
        "Deletes the address: Google Ads deliveries to it are refused from then on (Google does not retry a refusal; the leads stay in Google Ads for 30 days). Leads already received stay. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(leadWebhookEndpointInputSchema)
    .output(deleteLeadWebhookEndpointOutputSchema)
    .errors(changeLeadWebhookEndpointErrors)
    .handler(({ context, input }) =>
      leadWebhookEndpoints.delete({
        workspaceId: context.workspace.id,
        endpointId: input.endpointId,
      }),
    ),

  getLead: leadDataTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/leads/{leadId}",
      summary: "Get lead",
      description: `Returns one lead with its answers (personal data) and its status history. An erased lead has no answers (\`erased\` is true).${NEEDS_CONTACTS_SCOPE}${WORKSPACE_WIDE}`,
      tags: ["Ads"],
    })
    .input(getLeadInputSchema)
    .output(leadDetailSchema)
    .errors(getLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.get({
        workspaceId: context.workspace.id,
        leadId: input.leadId,
      }),
    ),

  setLeadStatus: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/{leadId}/status",
      summary: "Set lead status",
      description:
        "Moves a lead to `new`, `inProgress`, `qualified`, `converted` or `lost`, with history. Pass `expectedVersion` (the `version` you read) to refuse a change over a newer one (409 `adsLeadStale`), and `idempotencyKey` so a repeat returns the first result. A lead that was erased, quarantined or written by the old processor cannot be changed. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(setLeadStatusInputSchema)
    .output(leadChangeResultSchema)
    .errors(changeLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.setStatus({
        ...input,
        workspaceId: context.workspace.id,
        actor: actorOf(context),
      }),
    ),

  setLeadValue: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/{leadId}/value",
      summary: "Set lead value",
      description:
        "Sets the value of a lead as an exact decimal string with its ISO 4217 currency, or clears both with `value: null`. Same version check and idempotency as `ads.setLeadStatus`. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(setLeadValueInputSchema)
    .output(leadChangeResultSchema)
    .errors(changeLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.setValue({
        ...input,
        workspaceId: context.workspace.id,
        actor: actorOf(context),
      }),
    ),

  createLeadFromContact: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/from-contact",
      summary: "Create lead from conversation",
      description:
        "Turns a contact's conversation into a lead (source `conversation`). `inboxId` names the conversation's inbox and `touchId` the ad touch it came from (a `ContactReferralEvent` id); both are checked against the contact and the workspace, and the touch's ad is kept on the lead. A conversation and touch with an open lead returns that lead (`created: false`); after `ads.closeLead` the next call opens a new occurrence. Needs the lead engine to be switched on (409 `adsLeadReceiptsNotEnabled` otherwise). Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(createLeadFromContactInputSchema)
    .output(createLeadFromContactOutputSchema)
    .errors(createLeadFromContactErrors)
    .handler(({ context, input }) =>
      adsLeadService.createFromContact({
        ...input,
        workspaceId: context.workspace.id,
        actor: actorOf(context),
      }),
    ),

  closeLead: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/{leadId}/close",
      summary: "Close conversation lead",
      description:
        "Closes an open conversation lead so the next one for the same conversation and ad touch is a new occurrence. Repeating it is safe. Only a conversation lead can be closed (409 `adsLeadNotConversation`). Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(getLeadInputSchema)
    .output(closeLeadOutputSchema)
    .errors(closeLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.close({
        workspaceId: context.workspace.id,
        leadId: input.leadId,
      }),
    ),

  exportLeads: leadDataTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/exports",
      summary: "Export leads to CSV",
      description: `Queues a CSV of the leads matching the filter (no row limit; one column per answer label; cells that start with a formula character are guarded). The file is written in the background: poll \`ads.getLeadExport\` until \`status\` is \`ready\`, then call \`ads.downloadLeadExport\`. The file is private, kept 24 hours, and invalidated if any lead is erased meanwhile. Same filters as \`ads.listLeads\`; 409 \`adsLeadsBackfillPending\` until old leads are prepared. Needs a full-access token.${NEEDS_CONTACTS_SCOPE}`,
      tags: ["Ads"],
    })
    .input(createLeadExportInputSchema)
    .output(leadExportSchema)
    .errors(exportLeadsErrors)
    .handler(({ context, input }) =>
      adsLeadExportService.create({
        workspaceId: context.workspace.id,
        actorUserId: null,
        filters: input,
      }),
    ),

  getLeadExport: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/leads/exports/{exportId}",
      summary: "Get lead export",
      description:
        "The state of an export: `queued`, `running`, `ready`, `failed`, `invalidated` (a lead was erased) or `expired`.",
      tags: ["Ads"],
    })
    .input(getLeadExportInputSchema)
    .output(leadExportSchema)
    .errors(readLeadExportErrors)
    .handler(({ context, input }) =>
      adsLeadExportService.get({
        workspaceId: context.workspace.id,
        exportId: input.exportId,
      }),
    ),

  downloadLeadExport: leadDataTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/leads/exports/{exportId}/download",
      summary: "Download lead export",
      description: `A private link to the CSV that works for one minute; ask again for a new one. 409 \`adsLeadExportNotReady\` when the export is not ready, expired or invalidated.${NEEDS_CONTACTS_SCOPE}`,
      tags: ["Ads"],
    })
    .input(getLeadExportInputSchema)
    .output(downloadLeadExportOutputSchema)
    .errors(readLeadExportErrors)
    .handler(({ context, input }) =>
      adsLeadExportService.download({
        workspaceId: context.workspace.id,
        exportId: input.exportId,
      }),
    ),

  recoverLeads: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/recover",
      summary: "Check for missed leads",
      description:
        "Reads the lead forms of the connected Pages (or one `integrationId`) from the network under the Page's current connection and stores the leads the webhook missed; a lead that was held back for verification is recovered the same way. Bounded: when `complete` is false the next call (or the scheduled catch-up) continues where this one stopped. A Page can be checked once a minute (429 `adsLeadRecoveryCoolingDown`). Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(recoverLeadsInputSchema)
    .output(recoverLeadsOutputSchema)
    .errors(recoverLeadsErrors)
    .handler(({ context, input }) =>
      recoverLeadsOfWorkspace({
        workspaceId: context.workspace.id,
        integrationId: input.integrationId,
      }),
    ),

  eraseLead: adminTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/{leadId}/erase",
      summary: "Erase lead",
      description:
        "Erases one lead for good: its answers and consent answers are cleared on every copy of the lead, and a redelivery of it from the network is never stored again. Ids, status and value stay. Exports that may hold it are invalidated. Ask the person first: it cannot be undone. Repeating it is safe. Needs a full-access token with the `adsAdmin` scope.",
      tags: ["Ads"],
    })
    .input(getLeadInputSchema)
    .output(eraseLeadOutputSchema)
    .errors(eraseLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.erase({
        workspaceId: context.workspace.id,
        leadId: input.leadId,
      }),
    ),

  eraseContactLeads: adminTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/erase-contact",
      summary: "Erase contact leads",
      description:
        "Erases every lead of a contact (the same erasure that deleting the contact runs) while the contact stays. Cannot be undone. Needs a full-access token with the `adsAdmin` scope.",
      tags: ["Ads"],
    })
    .input(eraseContactLeadsInputSchema)
    .output(eraseContactLeadsOutputSchema)
    .errors(eraseLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.eraseContact({
        workspaceId: context.workspace.id,
        contactId: input.contactId,
      }),
    ),

  discardQuarantinedLead: adminTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/leads/{leadId}/discard-quarantine",
      summary: "Discard quarantined lead",
      description:
        "A lead delivery that an older version of the system queued cannot prove who accepted it, so it is kept apart (quarantined), never processed from the original delivery, and recovered on its own when the same lead is delivered again through the connected Page. This drops one such lead for good: its answers are cleared and a redelivery is not stored again. Repeating the call is safe. Any lead that is not quarantined is a 409 `adsLeadNotQuarantined`; an id outside the workspace is a 404. Ask the person first: it cannot be undone. Needs a full-access token with the `adsAdmin` scope.",
      tags: ["Ads"],
    })
    .input(
      discardQuarantinedLeadInputSchema.meta({
        examples: [{ leadId: "1234567890123456" }],
      }),
    )
    .output(
      discardQuarantinedLeadOutputSchema.meta({
        examples: [{ leadId: "1234567890123456", discarded: true }],
      }),
    )
    .errors(discardQuarantinedLeadErrors)
    .handler(({ context, input }) =>
      facebookLeadAdsLeadService
        .discardQuarantinedLead({
          workspaceId: context.workspace.id,
          leadId: input.leadId,
        })
        .then(({ leadId }) => ({ leadId, discarded: true as const })),
    ),
}
