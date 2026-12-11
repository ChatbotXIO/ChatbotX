import { folderService } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { sequenceService } from "@chatbotx.io/business/sequence"
import { folderTypes, rootFolderId } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingInFolder,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { callerCanViewEmailAndPhone } from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  createSequenceRequest,
  listSequencesResponse,
  publicUpsertSequenceStepRequest,
  updateSequenceSchema,
} from "../schema/action"
import {
  listSequencesPublicRequest,
  publicListSequenceStepContactsRequest,
  publicListSequenceStepContactsResponse,
} from "../schema/public"
import {
  createSequenceFolderPublicRequest,
  listSequenceFoldersPublicRequest,
  sequenceFolderIdParam,
  sequenceFolderResource,
  updateSequenceFolderPublicRequest,
} from "../schema/public-folders"
import { sequenceDetailResource } from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("broadcasts")

export const sequencesPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/sequences",
      summary: "List sequences",
      description:
        "Use this to find sequence ids before inspecting steps with `sequences.get` or subscribing contacts with `contacts.subscribeSequences`. Returns sequences available in the workspace; filter by `name`, `folderId` or `active`, sort with `sort`.",
      tags: ["Sequences"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(listSequencesPublicRequest)
    .output(listSequencesResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await sequenceService.list({
          ...input,
          sort: input.sort ?? [{ id: "createdAt", desc: true }],
          workspaceId: context.workspace.id,
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/sequences/{id}",
      summary: "Get sequence",
      description:
        "Use this to inspect one sequence and its steps after finding its id with `sequences.list`. Call `sequences.update` to change its settings or `sequences.upsertStep` to edit steps.",
      tags: ["Sequences"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Sequence id. Get it from `sequences.list`.",
        ),
      }),
    )
    .output(sequenceDetailResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await sequenceService.findWithSteps({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/sequences",
      summary: "Create sequence",
      description:
        "Creates an empty sequence. Add steps afterward via the builder UI or `sequences.upsertStep`.",
      successStatus: 201,
      tags: ["Sequences"],
    })
    .input(createSequenceRequest)
    .output(z.object({ sequenceId: z.string() }))
    .errors(possibleErrorsOnCreatingInFolder)
    .handler(
      async ({ context, input }) =>
        await sequenceService.create({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/sequences/{id}",
      summary: "Update sequence name or active state",
      description:
        "Changes a sequence name, active state or folder (`folderId`, from `sequences.listFolders`) without replacing its steps. Call `sequences.get` to inspect the current sequence, or use `sequences.list` to resolve its id.",
      successStatus: 204,
      tags: ["Sequences"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "default",
      }),
    })
    .input(
      updateSequenceSchema.and(
        z.object({
          id: zodBigintAsString().describe(
            "Sequence id. Get it from `sequences.list`.",
          ),
        }),
      ),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...data } = input
      await sequenceService.update(
        { workspaceId: context.workspace.id, id },
        data,
      )
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/sequences/{id}",
      summary: "Delete sequence",
      description:
        "Permanently deletes a sequence and all of its steps; this cannot be undone. Use `sequences.list` to find its id first, and `sequences.update` to deactivate it instead if you may need it again.",
      successStatus: 204,
      tags: ["Sequences"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Sequence id. Get it from `sequences.list`.",
        ),
      }),
    )
    .errors(possibleErrorsOnDeletingResource)
    .handler(
      async ({ context, input }) =>
        await sequenceService.delete({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  upsertStep: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/sequences/{id}/steps",
      summary: "Create or update sequence step",
      description:
        "Use this to add or edit a delay/wait step or a send-flow step in a sequence. Pass stepId to update an existing step; omit it to create a new one.",
      tags: ["Sequences"],
    })
    .input(
      publicUpsertSequenceStepRequest.and(
        z.object({
          id: zodBigintAsString().describe(
            "Sequence id. Get it from `sequences.list`.",
          ),
        }),
      ),
    )
    .output(z.object({ stepId: z.string() }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      // The `{id}` path segment is the sole source of truth for which
      // sequence is being scoped/owned — the body has no `sequenceId` field
      // to reconcile against it (see `publicUpsertSequenceStepRequest`).
      const { id, stepId, ...data } = input
      await sequenceService.assertOwned({
        workspaceId: context.workspace.id,
        sequenceId: id,
      })
      return await sequenceService.upsertStep({
        workspaceId: context.workspace.id,
        sequenceId: id,
        stepId,
        data,
      })
    }),

  deleteStep: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/sequences/{id}/steps/{stepId}",
      summary: "Delete sequence step",
      description:
        "Permanently removes one step from a sequence, identified by its `stepId`. Use `sequences.get` to see current steps first.",
      successStatus: 204,
      tags: ["Sequences"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Sequence id. Get it from `sequences.list`.",
        ),
        stepId: zodBigintAsString().describe("Sequence step id."),
      }),
    )
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await sequenceService.assertOwned({
        workspaceId: context.workspace.id,
        sequenceId: input.id,
      })
      // `{id}` is not decorative: without it the step resolves by `stepId`
      // alone and a step of another sequence in the same workspace would be
      // deleted through this sequence's URL.
      await sequenceService.deleteStep({
        workspaceId: context.workspace.id,
        sequenceId: input.id,
        stepId: input.stepId,
      })
    }),

  listStepContacts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/sequences/{id}/steps/{stepId}/contacts",
      summary: "List sequence step recipients by event type",
      description:
        "Returns contacts that reached one event (`message:sent`, `message:delivered`, `message:seen`, `message:failed` or `flow:clicked`; `message:received` and `flow:ref` behave like `message:delivered`) at one step of a sequence.",
      tags: ["Sequences"],
    })
    .input(publicListSequenceStepContactsRequest)
    .output(publicListSequenceStepContactsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      // `{id}` is the ownership anchor: without `assertOwned`, a `stepId`
      // belonging to another workspace's sequence would resolve through the
      // analytics lookup instead of 404ing (same reason `deleteStep` asserts).
      await sequenceService.assertOwned({
        workspaceId: context.workspace.id,
        sequenceId: input.id,
      })
      const { data, total, pageCount } =
        await sequenceService.listStepContactsPage({
          workspaceId: context.workspace.id,
          sequenceId: input.id,
          stepId: input.stepId,
          eventType: input.eventType,
          page: input.page,
          perPage: input.perPage,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        })
      return { data, total, pageCount }
    }),

  listFolders: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/sequence-folders",
      summary: "List sequence folders",
      description:
        "Lists the folders that organize sequences. Omit `parentId` for top-level folders. Use a folder id as `folderId` in `sequences.list`, `sequences.create` or `sequences.update`.",
      tags: ["Sequences"],
    })
    .input(listSequenceFoldersPublicRequest)
    .output(z.object({ data: z.array(sequenceFolderResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => ({
      data: await folderService.list({
        workspaceId: context.workspace.id,
        folderType: folderTypes.enum.sequence,
        parentId: input.parentId ?? rootFolderId,
        isTrash: input.isTrash,
      }),
    })),

  createFolder: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/sequence-folders",
      summary: "Create sequence folder",
      description:
        "Adds a folder for sequences. Use `sequences.listFolders` first to avoid duplicating an existing one. A `parentId` that is not a sequence folder of this workspace returns 404.",
      successStatus: 201,
      tags: ["Sequences"],
    })
    .input(createSequenceFolderPublicRequest)
    .output(sequenceFolderResource)
    .errors(possibleErrorsOnCreatingInFolder)
    .handler(
      async ({ context, input }) =>
        await folderService.create({
          workspaceId: context.workspace.id,
          data: {
            name: input.name,
            folderType: folderTypes.enum.sequence,
            parentId:
              input.parentId && input.parentId !== rootFolderId
                ? input.parentId
                : null,
          },
        }),
    ),

  updateFolder: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/sequence-folders/{id}",
      summary: "Rename sequence folder",
      description:
        "Changes a sequence folder's name without moving its sequences. Find the folder id with `sequences.listFolders`.",
      tags: ["Sequences"],
    })
    .input(updateSequenceFolderPublicRequest)
    .output(sequenceFolderResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await requireSequenceFolder(context.workspace.id, input.id)
      return await folderService.update({
        workspaceId: context.workspace.id,
        id: input.id,
        data: { name: input.name },
      })
    }),

  deleteFolder: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/sequence-folders/{id}",
      summary: "Delete sequence folder",
      description:
        "Permanently deletes a sequence folder and its sub-folders. Their sequences are not deleted, only unfiled.",
      successStatus: 204,
      tags: ["Sequences"],
    })
    .input(sequenceFolderIdParam)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      const folder = await requireSequenceFolder(context.workspace.id, input.id)
      await folderService.bulkDelete({
        workspaceId: context.workspace.id,
        ids: [folder.id],
      })
    }),
}

// `folderService.update`/`bulkDelete` take no folderType, so a folder of another
// type (tag, flow, ...) must read as missing here.
async function requireSequenceFolder(workspaceId: string, id: string) {
  const folder = await folderService.findOrFail({ workspaceId, id })
  if (folder.folderType !== folderTypes.enum.sequence) {
    throw notFoundException("Folder not found")
  }
  return folder
}
