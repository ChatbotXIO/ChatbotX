import {
  describeTemplateParameters,
  messengerIntegrationService,
  messengerMessageTemplateService,
} from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { templateParametersField } from "@/lib/public-api/template-parameters"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cloneMessengerMessageTemplate,
  createMessengerMessageTemplate,
  deleteContentSet,
  invalidateMessengerTemplatesCache,
  saveContentSet,
  syncMessengerMessageTemplatesForIntegration,
  updateMessengerMessageTemplate,
} from "../lib/message-template-operations"
import {
  createMessengerMessageTemplateRequest,
  deleteMessengerTemplateContentSetRequest,
  updateMessengerMessageTemplateRequest,
  updateMessengerTemplateContentSetResponse,
  upsertMessengerTemplateContentSetRequest,
} from "../schema/mutation"
import {
  listMessengerMessageTemplatesRequest,
  listMessengerMessageTemplatesResponse,
  messengerTemplateContentSetsGroupResponse,
  messengerTemplateContentSetsOverviewRequest,
  messengerTemplateContentSetsOverviewResponse,
} from "../schema/query"
import { messengerMessageTemplateResource } from "../schema/resource"

// Same scope as the WhatsApp template routes: both are the templates a
// broadcast can send.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("broadcasts")

const templateIdParam = z.object({
  id: zodBigintAsString().describe(
    "Template id. Get it from `messengerTemplates.list`.",
  ),
})

const channelIdParam = z.object({
  id: zodBigintAsString().describe(
    "Messenger channel (integration) id. Get it from `messengerChannels.list`.",
  ),
})

const updatedTemplateResponse = z.object({
  id: z.string().describe("Meta's id of the template (unchanged by an edit)."),
  templateId: z.string().describe("Local template id."),
  status: z
    .string()
    .describe(
      "Status after the edit as Meta lists it: normally `PENDING` (back in review). A rejection reason, if any, shows on Meta once reviewed.",
    ),
})

const createdTemplateResponse = z.object({
  id: z.string().describe("Meta's id of the new template."),
  templateId: z
    .string()
    .nullable()
    .describe(
      "Local template id to use with `messengerTemplates.get` and when sending. Null when Meta did not list the new template yet: run `messengerTemplates.sync` later.",
    ),
  status: z
    .string()
    .describe("`APPROVED`, `PENDING` or `REJECTED` as reported by Meta."),
  rejectionReason: z
    .string()
    .nullable()
    .describe("Meta's rejection reason when the template was rejected."),
  specificRejectionReason: z
    .string()
    .nullable()
    .describe("Meta's more specific rejection reason, when given."),
})

const cloneTemplateRequest = z
  .object({
    targetIntegrationMessengerIds: z
      .array(zodBigintAsString())
      .min(1)
      .max(20)
      .describe(
        "Messenger channels of this workspace to copy the template onto. The template's own Page is skipped.",
      ),
  })
  .and(templateIdParam)

const cloneTemplateResponse = z.object({
  succeeded: z.array(z.object({ channel: z.string() })),
  failed: z.array(z.object({ channel: z.string(), error: z.string() })),
})

export const messengerTemplatesPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger/templates",
      summary: "List Messenger templates",
      description:
        "Lists the Messenger message templates synced from Meta for this workspace's Pages, with their approval status. Filter by `integrationMessengerId`, `inboxId` or `status`. Use `messengerTemplates.sync` first if a template just created on Meta is missing.",
      tags: ["Messenger Templates"],
    })
    .input(
      // The service lists every template (the builder paginates separately).
      listMessengerMessageTemplatesRequest.omit({
        workspaceId: true,
        page: true,
        perPage: true,
        name: true,
      }),
    )
    .output(listMessengerMessageTemplatesResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await messengerMessageTemplateService.list({
          where: { ...input, workspaceId: context.workspace.id },
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger/templates/{id}",
      summary: "Get Messenger template",
      description:
        "Returns one Messenger message template with its components, status and `parameters`: the keys to fill in `templateParams` when sending it. Find its id with `messengerTemplates.list`.",
      tags: ["Messenger Templates"],
    })
    .input(templateIdParam)
    .output(
      messengerMessageTemplateResource.extend({
        parameters: templateParametersField,
      }),
    )
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const template =
        await messengerMessageTemplateService.findByIdForWorkspace({
          id: input.id,
          workspaceId: context.workspace.id,
        })
      if (!template) {
        throw notFoundException("Template not found")
      }
      return {
        ...template,
        parameters: describeTemplateParameters({
          channel: "messenger",
          components: template.components,
        }),
      }
    }),

  contentSetsOverview: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger-channels/{id}/content-sets",
      summary: "List Messenger channel templates with content set coverage",
      description:
        "Lists this Messenger channel's (Page's) templates with, for each, how many Pages have exactly its fields (`pageCount`), how many of them have a content set (`filledCount`, `coverage`), the set names, and whether a set's values differ between Pages. Filter with `filter` (`none`, `partial`, `full`) and `search`, and page with `page` and `perPage`. `counts` gives the number of templates per filter over the whole channel. Read one template's sets on every Page with `messengerTemplates.contentSets`.",
      tags: ["Messenger Templates"],
    })
    .input(
      messengerTemplateContentSetsOverviewRequest
        .omit({ workspaceId: true, integrationMessengerId: true })
        .and(channelIdParam),
    )
    .output(messengerTemplateContentSetsOverviewResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const { id, ...query } = input
      const workspaceId = context.workspace.id
      const integrationMessenger =
        await messengerIntegrationService.findByIdForWorkspace({
          id,
          workspaceId,
        })
      if (!integrationMessenger) {
        throw notFoundException("Messenger channel not found")
      }
      return await messengerMessageTemplateService.listContentSetsOverview({
        ...query,
        workspaceId,
        integrationMessengerId: id,
      })
    }),

  contentSets: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger/templates/{id}/content-sets",
      summary: "List Messenger template content sets",
      description:
        "Lists every Page's copy of this template (same name and language) with the content sets saved on it, its Page name and review status, and `compatible`: whether it has exactly the same fields and so can share the sets. `sets` gives each set name's coverage across the compatible Pages. Use the `templateId` of the compatible copies as the `templateId` of `targets` in `messengerTemplates.upsertContentSet` and `messengerTemplates.deleteContentSet`.",
      tags: ["Messenger Templates"],
    })
    .input(templateIdParam)
    .output(messengerTemplateContentSetsGroupResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await messengerMessageTemplateService.listContentSetsGroup({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  upsertContentSet: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/messenger/templates/{id}/content-sets",
      summary: "Save Messenger template content set",
      description:
        "Saves a named set of values (e.g. `Tết`, `Trung thu`) that a broadcast prefills when this template is picked, so they are not typed again for every Page. Send the keys listed in `messengerTemplates.get` `parameters` (e.g. `body.1`); a set with the same name is replaced, otherwise one is added (rename with `renameFrom`). To save it on the same template of other Pages, list the copies with `messengerTemplates.contentSets` and pass them as `targets`: each `{ templateId }` gets the shared `params`, and one with its own `params` gets those instead, for a Page that needs different content (all-or-nothing, one transaction). Returned by `messengerTemplates.get` as `contentSets`. A broadcast takes sets by name, in priority order, with `contentSets` (each template uses the first one it has), or the default set.",
      tags: ["Messenger Templates"],
    })
    .input(upsertMessengerTemplateContentSetRequest.and(templateIdParam))
    .output(updateMessengerTemplateContentSetResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...request } = input
      return await saveContentSet({
        workspaceId: context.workspace.id,
        id,
        ...request,
      })
    }),

  deleteContentSet: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/messenger/templates/{id}/content-sets",
      summary: "Delete Messenger template content set",
      description:
        "Deletes the content set called `name` from this template or, with `targets` (from `messengerTemplates.contentSets`), from exactly those Pages' copies (all-or-nothing). A Page without that set is counted as `unchanged`. The default set cannot be deleted while the template has other sets: make another the default first with `messengerTemplates.upsertContentSet` and `isDefault` (422 listing the Pages, nothing is deleted); the last remaining set can always be deleted. Broadcasts already created are not changed.",
      tags: ["Messenger Templates"],
    })
    .input(deleteMessengerTemplateContentSetRequest.and(templateIdParam))
    .output(updateMessengerTemplateContentSetResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...request } = input
      return await deleteContentSet({
        workspaceId: context.workspace.id,
        id,
        ...request,
      })
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger-channels/{id}/templates",
      summary: "Create Messenger template",
      description:
        "Creates a utility message template on a Messenger Page (it is submitted to Meta for approval) and mirrors it locally. A template Meta rejects is still created: check `status` and `rejectionReason`. A `text_and_image` header downloads `headerImageUrl` from a public address. The returned `id` is Meta's template id, not the local one: find the local template (for `messengerTemplates.get`) in `messengerTemplates.list` by name.",
      successStatus: 201,
      tags: ["Messenger Templates"],
    })
    .input(createMessengerMessageTemplateRequest.and(channelIdParam))
    .output(createdTemplateResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...request } = input
      const workspaceId = context.workspace.id
      const integrationMessenger =
        await messengerIntegrationService.findByIdForWorkspace({
          id,
          workspaceId,
        })
      if (!integrationMessenger) {
        throw notFoundException("Messenger channel not found")
      }
      const created = await createMessengerMessageTemplate({
        workspaceId,
        integrationMessenger,
        request,
      })
      return {
        id: created.id,
        templateId: created.templateId,
        status: created.status,
        rejectionReason: created.rejectionReason ?? null,
        specificRejectionReason: created.specificRejectionReason ?? null,
      }
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/messenger/templates/{id}",
      summary: "Edit Messenger template",
      description:
        "Edits the components of a Messenger template on Meta (header, body, buttons): its name, language and category cannot change. Only `APPROVED`, `REJECTED` or `PAUSED` templates can be edited (a `PENDING` one is under review: 422, nothing is sent). Meta replaces ALL components, so send the whole template body again, not just what changed. The template goes back to Meta's review: `status` is normally `PENDING` until it is approved. The local copy is refreshed at once, and the values of content sets (`messengerTemplates.contentSets`) for fields the template no longer has are dropped from this Page's copy only; other Pages' copies keep theirs and leave the group, because the template's fields changed. A template with a footer, a video or document header, named parameters or quick-reply buttons cannot be edited here (422), since Meta would drop them. A `text_and_image` header downloads `headerImageUrl` from a public address; to keep the current image, send the `example.header_handle[0]` link from `messengerTemplates.get`: the template is first refreshed from Meta because that link expires, and if that fails you get a 422 and must send the image again.",
      tags: ["Messenger Templates"],
    })
    .input(updateMessengerMessageTemplateRequest.and(templateIdParam))
    .output(updatedTemplateResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...request } = input
      return await updateMessengerMessageTemplate({
        workspaceId: context.workspace.id,
        id,
        request,
      })
    }),

  clone: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger/templates/{id}/clone",
      summary: "Clone Messenger template",
      description:
        "Creates the template on other Messenger channels of this workspace (never on its own Page, and never on another workspace). Each target is reported in `succeeded` or `failed`; an image header is re-uploaded to each target Page. A template Meta leaves pending is reported as failed with its status and is not synced until it is approved: run `messengerTemplates.sync` later.",
      tags: ["Messenger Templates"],
    })
    .input(cloneTemplateRequest)
    .output(cloneTemplateResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const source = await messengerMessageTemplateService.findByIdForWorkspace(
        { id: input.id, workspaceId },
      )
      if (!source) {
        throw notFoundException("Template not found")
      }
      const requested = new Set(input.targetIntegrationMessengerIds)
      const pages = await messengerIntegrationService.listByWorkspaceIdOrId({
        workspaceId,
      })
      const targets = pages.filter(
        (page) =>
          requested.has(page.id) &&
          page.pageId !== source.integrationMessenger.pageId,
      )
      if (targets.length === 0) {
        throw notFoundException("No target channels found in this workspace")
      }
      return await cloneMessengerMessageTemplate({
        sourceWorkspaceId: workspaceId,
        sourceTemplate: source,
        targets,
      })
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/messenger/templates/{id}",
      summary: "Delete Messenger template",
      description:
        "Removes the template from this workspace's local list only. Meta keeps the template, and `messengerTemplates.sync` brings it back.",
      successStatus: 204,
      tags: ["Messenger Templates"],
    })
    .input(templateIdParam)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const template =
        await messengerMessageTemplateService.findByIdForWorkspace({
          id: input.id,
          workspaceId,
        })
      if (!template) {
        throw notFoundException("Template not found")
      }
      await messengerMessageTemplateService.delete({
        id: template.id,
        integrationMessengerId: template.integrationMessengerId,
      })
      await invalidateMessengerTemplatesCache([workspaceId])
    }),

  sync: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger-channels/{id}/templates/sync",
      summary: "Sync Messenger templates",
      description:
        "Pulls the Page's message templates and their approval status from Meta into this workspace. Run it after creating or editing a template on Meta, or to refresh a `PENDING` status. Then read the result with `messengerTemplates.list`.",
      successStatus: 204,
      tags: ["Messenger Templates"],
    })
    .input(channelIdParam)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const integrationMessenger =
        await messengerIntegrationService.findByIdForWorkspace({
          id: input.id,
          workspaceId,
        })
      if (!integrationMessenger) {
        throw notFoundException("Messenger channel not found")
      }
      await syncMessengerMessageTemplatesForIntegration({
        workspaceId,
        integrationMessenger,
      })
      await invalidateMessengerTemplatesCache([workspaceId])
    }),
}
