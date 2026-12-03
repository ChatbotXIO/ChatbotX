import { resolveContactFilterValueLabels } from "@chatbotx.io/business"
import { FILTER_VALUE_LABELS_TOKEN_PATH } from "@/features/contact-filter/lib/api-paths"
import { listContactFilterFieldsForAPI } from "@/features/contact-filter/lib/list-contact-filter-fields"
import {
  listContactFilterFieldsPublicRequest,
  listContactFilterFieldsPublicResponse,
} from "@/features/contact-filter/schema/public"
import {
  resolveFilterValueLabelsPublicRequest,
  resolveFilterValueLabelsPublicResponse,
} from "@/features/contact-filter/schema/value-labels"
import { PIPELINE_TOKEN_SCOPE } from "@/features/pipelines/lib/access"
import {
  possibleErrorsOnListingResource,
  possibleIdempotencyErrors,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("contacts")

export const contactsFilterFieldsPublicRouter = {
  listFilterFields: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contacts/filter-fields",
      summary: "List contact filter fields",
      description:
        "Returns the static fields available for `contactFilter` conditions (with each field's supported operators), plus the workspace's actual custom fields, bot fields, and tags (and `pipelineItems` (empty for `surface=flowCondition`, whose Condition step cannot store pipeline conditions): the pipelines with their stages and the shapes of `pipelineItem` conditions, e.g. contacts with an open item in a stage) so a filter condition can reference a real id/name instead of guessing one. Each custom/bot field also carries `valueType`, the value to copy into a `customField`/`botField` condition's `valueType`. Pass `surface=flowCondition` when building a flow Condition step; it additionally lists runtime-only fields (e.g. `isWithinWorkingHours`, whose values are `workingHours.list` ids and `assignedAgent`). Use this before building a `contactFilter` for `contacts.list` or `contacts.count` — including to look up a contact by email or phone number, which are the `email`/`phone` static fields here, not a `customField` condition. To look a contact up by its id use `contactId`, or by a channel id use that channel's field (`whatsappId`, `whatsappBsuid`, `messengerPsid`, `instagramIgsid`, ...); these take exact matches only; each carries `valueShapes`, and the channel id fields also carry `identifier` (channel, normalization, example). The negative operators (`ne`, `notIn`, `isEmpty`) also match contacts that have no id on that channel.",
      tags: ["Contacts"],
    })
    .input(listContactFilterFieldsPublicRequest)
    .output(listContactFilterFieldsPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listContactFilterFieldsForAPI({
          workspaceId: context.workspace.id,
          surface: input.surface,
        }),
    ),

  resolveFilterValueLabels: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: FILTER_VALUE_LABELS_TOKEN_PATH,
      summary: "Resolve contact filter tag names",
      description:
        "Turns the tag ids a `contactFilter` references into tag names, up to 500 ids; an id that no longer exists is simply absent. Names of other referenced resources come from their own list routes. A pure read (POST only because the id lists do not fit a query string).",
      successStatus: 200,
      tags: ["Contacts"],
    })
    .input(resolveFilterValueLabelsPublicRequest)
    .output(resolveFilterValueLabelsPublicResponse)
    .errors({
      ...possibleErrorsOnListingResource,
      ...possibleIdempotencyErrors,
    })
    .handler(
      async ({ context, input }) =>
        await resolveContactFilterValueLabels({
          workspaceId: context.workspace.id,
          ids: input,
          pipelineScope: PIPELINE_TOKEN_SCOPE,
        }),
    ),
}
