import { adsTrackingLinkService } from "@chatbotx.io/business/ads-tracking-link"
import {
  costEntryIdInputSchema,
  costEntrySchema,
  createCostEntryInputSchema,
  createTrackingLinkInputSchema,
  listCostEntriesInputSchema,
  listCostEntriesOutputSchema,
  listTrackingLinksOutputSchema,
  trackingLinkIdInputSchema,
  trackingLinkSchema,
  updateTrackingLinkInputSchema,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  costEntryCreateErrors,
  costEntryListErrors,
  trackingLinkCreateErrors,
  trackingLinkUpdateErrors,
} from "../lib/tracking-link-error-sets"

// Owner decision (2026-12-24): writing needs the `ads` scope; reads too, as
// every Ads read of this API. An API-token write has no member (`createdById`
// null).
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")
const API_EDITOR = { userId: null }

const DOCS_ONLY =
  "How each channel carries the code is built from its official documentation, not checked on a real message yet."

/** `ads.*TrackingLink*` and `ads.*CostEntr*`: the builder's twins are in `tracking-links.ts`. */
export const adsTrackingLinksPublicRouter = {
  createTrackingLink: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/tracking-links",
      summary: "Create ad tracking link",
      description: `A link for an ad on a network we cannot read (Zalo Ads, LINE Ads, Telegram Ads): name the ad, pick the inbox the customer lands in, put the returned \`url\` in the ad. A customer who arrives through it and writes counts as "from this ad" in \`ads.getAttributedAds\` (row \`<network>:at:<id>\`), \`ads.getTimeReport\` and the clicked-ad contact filter. Attribution only: no flow is sent. Inboxes: Messenger, Instagram, Telegram (\`t.me/<bot>?start=at_<code>\`), WhatsApp and LINE (the customer sees \`/ref-at_<code>\` typed in and must send it unchanged), Zalo (\`zalo.me/<OA id>?open_type=c&prefill_text=<greeting>&dynamic_param=at_<code>\`; \`greeting\` is the text pre-filled in the customer's chat box, default "Xin chào", Zalo only). Any other inbox is refused (\`trackingLinkChannelUnsupported\`). ${DOCS_ONLY} Add its cost with \`ads.createCostEntry\`.`,
      successStatus: 201,
      tags: ["Ads"],
    })
    .input(
      createTrackingLinkInputSchema.meta({
        examples: [
          {
            name: "Banner Zalo tháng 1",
            network: "zalo",
            inboxId: "123456789",
          },
        ],
      }),
    )
    .output(trackingLinkSchema)
    .errors(trackingLinkCreateErrors)
    .handler(({ context, input }) =>
      adsTrackingLinkService.create(
        { ...input, workspaceId: context.workspace.id },
        API_EDITOR,
      ),
    ),

  listTrackingLinks: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/tracking-links",
      summary: "List ad tracking links",
      description:
        "Every tracking link of the workspace (at most 500), newest first, each with its `url` and its ad key (`adKey`) in the reports. Read its numbers with `ads.getAttributedAds` (`network` = the link's network, `level: ad`). Read only.",
      tags: ["Ads"],
    })
    .input(z.object({}))
    .output(listTrackingLinksOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await adsTrackingLinkService.list({
        workspaceId: context.workspace.id,
      }),
    })),

  updateTrackingLink: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/tracking-links/{id}",
      summary: "Update ad tracking link",
      description:
        "Changes the ad's name or campaign name (`null` clears the campaign), or a Zalo link's `greeting` (refused for any other channel: `trackingLinkGreetingNeedsZalo`). The network and inbox never change: create another link instead. The link itself stays the same.",
      tags: ["Ads"],
    })
    .input(updateTrackingLinkInputSchema)
    .output(trackingLinkSchema)
    .errors(trackingLinkUpdateErrors)
    .handler(({ context, input }) =>
      adsTrackingLinkService.update({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  deleteTrackingLink: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/tracking-links/{id}",
      summary: "Delete ad tracking link",
      description:
        "Deletes the link and its cost entries. Customers already counted stay in the reports under its ad key, without a name; the link counts no new ones. Ask the person first: it cannot be undone.",
      successStatus: 204,
      tags: ["Ads"],
    })
    .input(trackingLinkIdInputSchema)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await adsTrackingLinkService.delete({
        id: input.id,
        workspaceId: context.workspace.id,
      })
    }),

  createCostEntry: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/tracking-links/{trackingLinkId}/cost-entries",
      summary: "Add tracking link cost",
      description:
        "Money spent on the ad over whole days of the workspace timezone (`fromDate` to `toDate`, both included). It is split evenly over the days, the remainder on the last day, and shown as the link row's spend in `ads.getAttributedAds` (700000 VND over 7 days: 100000 VND a day). Refused when another entry of the link covers one of the days (`costEntryOverlap`: delete it first) or is in another currency (`costEntryCurrencyMismatch`: two currencies are never added up).",
      successStatus: 201,
      tags: ["Ads"],
    })
    .input(
      createCostEntryInputSchema.meta({
        examples: [
          {
            trackingLinkId: "123456789",
            fromDate: "2026-12-10",
            toDate: "2026-12-16",
            amount: "700000",
            currency: "VND",
          },
        ],
      }),
    )
    .output(costEntrySchema)
    .errors(costEntryCreateErrors)
    .handler(({ context, input }) =>
      adsTrackingLinkService.createCostEntry(
        { ...input, workspaceId: context.workspace.id },
        API_EDITOR,
      ),
    ),

  listCostEntries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/tracking-links/{trackingLinkId}/cost-entries",
      summary: "List tracking link cost entries",
      description:
        "Every cost entry of one tracking link, oldest first. Read only.",
      tags: ["Ads"],
    })
    .input(listCostEntriesInputSchema)
    .output(listCostEntriesOutputSchema)
    .errors(costEntryListErrors)
    .handler(async ({ context, input }) => ({
      data: await adsTrackingLinkService.listCostEntries({
        trackingLinkId: input.trackingLinkId,
        workspaceId: context.workspace.id,
      }),
    })),

  deleteCostEntry: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/cost-entries/{id}",
      summary: "Delete tracking link cost entry",
      description:
        "Deletes one cost entry (`id` from `ads.listCostEntries`); the link's spend drops by it. Ask the person first.",
      successStatus: 204,
      tags: ["Ads"],
    })
    .input(costEntryIdInputSchema)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await adsTrackingLinkService.deleteCostEntry({
        id: input.id,
        workspaceId: context.workspace.id,
      })
    }),
}
