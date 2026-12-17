import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"
import {
  callerCanViewEmailAndPhone,
  contactIdFor,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { refreshContactProfile } from "../../lib/refresh-contact-profile"
import { refreshContactProfilePublicResponse } from "../../schema/public/refresh-profile"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("contacts")

export const contactsRefreshProfilePublicRouter = {
  refreshProfile: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/refresh-profile",
      summary: "Refresh contact profile from channel",
      description:
        'Re-fetches the contact\'s profile (name, avatar, ...) from the channel API for the given contact inbox, when the channel supports on-demand profile lookup. For a Messenger contact that already has a name, fills only an empty gender, locale and timezone, when none of the three is known. Returns `{status:"skipped",reason:...}` rather than an error when nothing needed refreshing.',
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
        contactInboxId: zodBigintAsString().describe(
          "Id (numeric string) of the contact's channel inbox connection to refresh from.",
        ),
      }),
    )
    .output(refreshContactProfilePublicResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const contactId = await contactIdFor(context, input.identifier)
      return await refreshContactProfile({
        workspaceId,
        contactId,
        contactInboxId: input.contactInboxId,
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
      })
    }),
}
