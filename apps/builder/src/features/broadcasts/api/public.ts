import { broadcastService } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import {
  broadcastStatuses,
  resolveBroadcastAudienceRange,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { resolveContactAvatars } from "@/features/contacts/queries/resolve-contact-avatars"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnActivatingBroadcast,
  possibleErrorsOnCountingWithBody,
  possibleErrorsOnCreatingBroadcast,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { callerCanViewEmailAndPhone } from "@/lib/public-api/member-scope"
import { BROADCAST_STOP_TOKEN_PATH } from "@/lib/workspace/authorize-workspace-access"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { BROADCAST_AUDIENCE_PREVIEW_TOKEN_PATH } from "../lib/api-paths"
import { resolvePublicBroadcastTemplateParams } from "../lib/resolve-public-template-params"
import {
  resolveScheduleTime,
  resumeBroadcastSchema,
  scheduleBroadcastSchema,
  updateBroadcastSchema,
} from "../schema/action"
import {
  createBroadcastPublicRequest,
  listBroadcastsPublicRequest,
  previewBroadcastAudiencePublicRequest,
  previewBroadcastAudiencePublicResponse,
  publicListBroadcastContactsRequest,
  publicListBroadcastContactsResponse,
} from "../schema/public"
import {
  listBroadcastAudienceResponse,
  publicListBroadcastsResponse,
} from "../schema/query"
import { publicBroadcastResource } from "../schema/resource"
import { broadcastsRecurrencePublicRouter } from "./public-recurrence"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("broadcasts")

// A workspace-token caller is a workspace-level credential mintable only by
// a superAdmin, so `callerCanViewEmailAndPhone(context)` is true for it. A
// member principal (mobile JWT) is held to its own `emailAndPhone` permission,
// like the builder UI: the create/edit/resend/duplicate routes refuse a
// restricted audience condition (`usesRestrictedFields` →
// BroadcastRestrictedFilterException), `previewAudience` drops such conditions
// (as the builder's preview does), and `getAudience` masks the recipients'
// email and phone.

export const broadcastsPublicRouter = {
  ...broadcastsRecurrencePublicRouter,

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/broadcasts",
      summary: "List broadcasts",
      description:
        "Use this to find broadcasts before inspecting one with `broadcasts.get` or stopping one with `broadcasts.stop`. Filter by `status`, `name`, `channel` or a `scheduledFrom`/`scheduledTo` window; newest first unless `sort` is given. Each broadcast includes its channel, subaction, template, audience filter and per-page targets.",
      tags: ["Broadcasts"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(listBroadcastsPublicRequest)
    .output(publicListBroadcastsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.list({
          workspaceId: context.workspace.id,
          ...input,
          sort: input.sort ?? [{ id: "createdAt", desc: true }],
          name: input.name ?? null,
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/broadcasts/{idOrName}",
      summary: "Get broadcast",
      description:
        "Use this to inspect a broadcast by id or name after finding it with `broadcasts.list`. Call `broadcasts.schedule` for a draft or `broadcasts.stop` for a sending broadcast.",
      tags: ["Broadcasts"],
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
        idOrName: z
          .string()
          .describe(
            "Broadcast id (numeric string) or exact name. Get it from `broadcasts.list`.",
          ),
      }),
    )
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.findByIdOrName({
          workspaceId: context.workspace.id,
          idOrName: input.idOrName,
        }),
    ),

  getAudience: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/broadcasts/{idOrName}/audience",
      summary: "Get broadcast audience",
      description:
        "Returns the paginated audience list a broadcast was or will be sent to. Use `broadcasts.get` to find its id or name first.",
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        idOrName: z
          .string()
          .describe(
            "Broadcast id (numeric string) or exact name. Get it from `broadcasts.list`.",
          ),
        page: z.coerce
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Page number, starting at 1."),
        perPage: z.coerce
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Number of items per page."),
      }),
    )
    .output(listBroadcastAudienceResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.listAudience({
          idOrName: input.idOrName,
          workspaceId: context.workspace.id,
          page: input.page,
          perPage: input.perPage,
          includeEmailAndPhone: callerCanViewEmailAndPhone(context),
        }),
    ),

  previewAudience: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: BROADCAST_AUDIENCE_PREVIEW_TOKEN_PATH,
      summary: "Preview broadcast audience before send",
      description:
        'Counts and lists the contact inboxes a broadcast would be sent to, without creating anything. `total` is the size of the whole audience (the `audienceRangeStart`/`audienceRangeEnd` window already applied, one contact on several channels counts once per channel); `data` is one page of it in send order (ascending contact inbox id), `page` from 1 and `perPage` up to 50. Select the audience like `broadcasts.create`: `subaction`, `contactFilter` (only contacts with a DM are counted unless it has a `lastInteraction` condition), the window, and the inboxes with `inboxIds`, or `channels` (`omnichannel` = every channel), or an integration id; none given means an empty audience (`total` 0). `fullName`, `avatar` and `occurredAt` come from the contact. Use `perPage: 1` when you only need `total`. On very large audiences pass `countMode: "bounded"`: the count then stops at `countCap` and `totalCountCapped: true` means `total` is a lower bound (it can even be 0 when the window starts past `countCap`, which is not an empty audience); an exact count that takes too long fails with 503 `countTimeout`. A page past the window is empty. Use `broadcasts.getAudience` for a broadcast that already exists.',
      tags: ["Broadcasts"],
    })
    .input(previewBroadcastAudiencePublicRequest)
    .output(previewBroadcastAudiencePublicResponse)
    .errors(possibleErrorsOnCountingWithBody)
    .handler(async ({ context, input }) => {
      const audience = {
        workspaceId: context.workspace.id,
        channels: input.channels,
        inboxIds: input.inboxIds,
        integrationWhatsappId: input.integrationWhatsappId,
        integrationMessengerId: input.integrationMessengerId,
        contactFilter: input.contactFilter,
        // As in the builder's preview: a member without email/phone has those
        // conditions dropped, so the count cannot confirm a guessed value.
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        subaction: input.subaction,
        audienceRange: resolveBroadcastAudienceRange(input),
      }
      const [counted, rows] = await Promise.all([
        broadcastService.countAudience({
          ...audience,
          countMode: input.countMode,
        }),
        broadcastService.listAudiencePreview({
          ...audience,
          page: input.page ?? 1,
          perPage: input.perPage ?? 20,
        }),
      ])
      const withAvatars = await resolveContactAvatars(
        rows.map((row) => ({ ...row, id: row.contactId })),
        context.workspace.id,
        { publicUrls: true },
      )
      return {
        ...counted,
        data: withAvatars.map(({ id: _id, createdAt, ...row }) => ({
          ...row,
          occurredAt: createdAt.toISOString(),
        })),
      }
    }),

  // Delivery stats already have a public route under the `analytics` scope
  // (`GET /v1/analytics/broadcasts/{broadcastId}/stats`, cached) — not
  // duplicated here.

  listContacts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/broadcasts/{id}/contacts",
      summary: "List broadcast recipients by event type",
      description:
        "Returns contacts that reached one event for a broadcast (`message:sent`, `message:delivered`, `message:seen`, `message:failed`, `flow:clicked`, `contactInfo:phoneCaptured` or `contactInfo:emailCaptured`; `message:received` and `flow:ref` behave like `message:delivered`).",
      tags: ["Broadcasts"],
    })
    .input(publicListBroadcastContactsRequest)
    .output(publicListBroadcastContactsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const { id, eventType, page, perPage } = input
      return await broadcastService.listContactsPage({
        workspaceId: context.workspace.id,
        broadcastId: id,
        eventType,
        page,
        perPage,
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
      })
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts",
      summary: "Create broadcast",
      description:
        "Starts a broadcast as a draft or scheduled send for the supplied audience. Set `schedulesType: recurring` with a `recurrence` rule to repeat it daily, weekly or monthly; check the rule first with `broadcasts.previewRecurrence`. For a template broadcast, fill the template with `templateParams` (keys from the template's `parameters`; a key you leave out comes from its content set) instead of building `templateData`. For a Messenger template, you can instead choose content sets with `contentSets` (`[{templateName, language, setName}]`, names from `messengerTemplates.list`): the Pages that have each template with that set are derived and filled for you; see the field description for how it combines with `targets`. Use `broadcasts.list` to avoid duplicates, then use `broadcasts.schedule` to control its send time.",
      successStatus: 201,
      tags: ["Broadcasts"],
    })
    .input(createBroadcastPublicRequest)
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnCreatingBroadcast)
    .handler(async ({ context, input }) =>
      broadcastService.create({
        ...(await resolvePublicBroadcastTemplateParams({
          workspaceId: context.workspace.id,
          request: input,
        })),
        workspaceId: context.workspace.id,
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
      }),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/broadcasts/{id}",
      summary: "Rename broadcast",
      description:
        "Changes a broadcast's name only. Use `broadcasts.updateDraft` to change a draft's full payload.",
      tags: ["Broadcasts"],
    })
    .input(
      updateBroadcastSchema.and(
        z.object({
          id: zodBigintAsString().describe(
            "Broadcast id. Get it from `broadcasts.list`.",
          ),
        }),
      ),
    )
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...data } = input
      await broadcastService.update(
        { workspaceId: context.workspace.id, id },
        data,
      )
      return await broadcastService.findByIdOrName({
        workspaceId: context.workspace.id,
        idOrName: id,
      })
    }),

  updateDraft: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/broadcasts/{id}/draft",
      summary: "Replace draft broadcast payload",
      description:
        "Replaces a draft's complete payload and can schedule it when `saveAsDraft` is false. Call `broadcasts.get` to inspect the draft first, or use `broadcasts.schedule` to keep its payload. Scheduling it is refused like `broadcasts.schedule` (400, retry shortly) while a draft moved back mid-preparation is still clearing its previous recipients.",
      tags: ["Broadcasts"],
    })
    .input(
      createBroadcastPublicRequest.and(
        z.object({
          id: zodBigintAsString().describe(
            "Broadcast id. Get it from `broadcasts.list`.",
          ),
        }),
      ),
    )
    // `status` is what tells the caller whether `saveAsDraft: false` actually
    // promoted the draft to `scheduled` — the service already computes it, so
    // declaring it here avoids a follow-up GET (zod strips undeclared keys
    // silently, so omitting it dropped the field from the response entirely).
    .output(z.object({ id: z.string(), status: broadcastStatuses }))
    .errors(possibleErrorsOnActivatingBroadcast)
    .handler(async ({ context, input }) => {
      const { id, ...request } = input
      return await broadcastService.updateDraft({
        workspaceId: context.workspace.id,
        broadcastId: id,
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        data: await resolvePublicBroadcastTemplateParams({
          workspaceId: context.workspace.id,
          request,
        }),
      })
    }),

  schedule: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/schedule",
      summary: "Schedule draft broadcast",
      description:
        "Moves a draft broadcast to its scheduled state using the provided schedule; for `schedulesType: recurring` it starts the repeating schedule (send `recurrence` to replace the saved rule, or omit it to keep it). Call `broadcasts.get` to inspect it first, or use `broadcasts.updateDraft` to change its payload. A draft moved back from `scheduled` mid-preparation may still be clearing its previous recipients; it then fails with 400 and a message to retry shortly, and succeeds once the cleanup finishes.",
      tags: ["Broadcasts"],
    })
    .input(
      scheduleBroadcastSchema.and(
        z.object({
          id: zodBigintAsString().describe(
            "Broadcast id. Get it from `broadcasts.list`.",
          ),
        }),
      ),
    )
    .output(z.object({ id: z.string() }))
    .errors(possibleErrorsOnActivatingBroadcast)
    .handler(async ({ context, input }) => {
      const { id, ...data } = input
      return await broadcastService.scheduleDraft({
        workspaceId: context.workspace.id,
        broadcastId: id,
        schedulesType: data.schedulesType,
        schedulesAt: resolveScheduleTime(data),
        sendRatePerMinute: data.sendRatePerMinute,
        recurrence: data.recurrence,
      })
    }),

  moveToDraft: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/move-to-draft",
      summary: "Move scheduled broadcast back to draft",
      description:
        "Reverses a broadcast's `scheduled` state so its payload can be edited again. For a repeating broadcast it stops the schedule, running or paused, so the rule can be edited; slots that pass while it is a draft are skipped. Only matches a broadcast whose status is `scheduled`, or a repeating one that is `recurring` or paused (`cancelled`); 404 otherwise. Use `broadcasts.updateDraft` afterward, or `broadcasts.schedule` to re-schedule (recipients a half-done preparation left behind are cleared in the background first).",
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .output(z.object({ id: z.string() }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.moveToDraft({
          workspaceId: context.workspace.id,
          broadcastId: input.id,
        }),
    ),

  stop: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: BROADCAST_STOP_TOKEN_PATH,
      summary: "Stop broadcast",
      description:
        "Stops a broadcast while it is sending and returns its id. On a repeating broadcast (status `recurring`) it pauses the schedule: no new runs start, a run already sending carries on. Allowed even when the workspace trial has expired, like the builder. Call `broadcasts.get` to confirm its state first, or use `broadcasts.moveToDraft` for scheduled broadcasts. The system also stops a broadcast on its own when the channel page is blocked from sending: the broadcast then has a `statusReason` (and `statusErrorMessage`, `statusInboxId`) in `broadcasts.get`.",
      tags: ["Broadcasts"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "default",
      }),
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .output(z.object({ id: z.string() }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.stopSending({
          workspaceId: context.workspace.id,
          broadcastId: input.id,
        }),
    ),

  resume: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/resume",
      summary: "Resume stopped broadcast",
      description:
        "Resumes sending a stopped broadcast where it left off. On a paused repeating broadcast it restarts the schedule and returns `nextRunAt`; slots that passed while it was paused are not sent. Only matches a broadcast whose status is `cancelled`; 404 otherwise. Use `broadcasts.stop` to pause a sending broadcast. A broadcast the system stopped (it has a `statusReason`) is resumed the same way and is not blocked, but if the channel page is still blocked from sending the first message fails and it stops again, and sending while blocked can lead to a heavier restriction: check the page is unblocked first. Resuming clears `statusReason`.",
      tags: ["Broadcasts"],
    })
    .input(
      resumeBroadcastSchema.and(
        z.object({
          id: zodBigintAsString().describe(
            "Broadcast id. Get it from `broadcasts.list`.",
          ),
        }),
      ),
    )
    .output(
      z.object({
        id: z.string(),
        nextRunAt: z
          .date()
          .optional()
          .describe("A repeating broadcast only: when its next run is due."),
      }),
    )
    .errors(possibleErrorsOnActivatingBroadcast)
    .handler(
      async ({ context, input }) =>
        await broadcastService.resumeSending({
          workspaceId: context.workspace.id,
          broadcastId: input.id,
          sendRatePerMinute: input.sendRatePerMinute,
        }),
    ),

  resend: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/resend",
      summary: "Resend sent or failed broadcast",
      description:
        "Clones a sent or failed broadcast into a new immediately-scheduled one. Only matches a broadcast whose status is sent or failed.",
      successStatus: 201,
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnActivatingBroadcast)
    .handler(
      async ({ context, input }) =>
        await broadcastService.resend({
          workspaceId: context.workspace.id,
          id: input.id,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        }),
    ),

  duplicate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/duplicate",
      summary: "Duplicate broadcast",
      description:
        "Copies the broadcast into a new draft with a deduplicated name, including its targets and audience filter.",
      successStatus: 201,
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.cloneBroadcast({
          workspaceId: context.workspace.id,
          broadcastId: input.id,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        }),
    ),

  // Deprecated — use `broadcasts.duplicate` instead. Kept for backward
  // compatibility with the pre-consolidation `/clone` path; hidden from
  // MCP/CLI tool listings.
  clone: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/broadcasts/{id}/clone",
      summary: "Clone broadcast",
      description:
        "Deprecated — renamed to `broadcasts.duplicate` at `/duplicate`; this route does the same copy, kept only for callers still on the old path.",
      successStatus: 201,
      deprecated: true,
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .output(publicBroadcastResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await broadcastService.cloneBroadcast({
          workspaceId: context.workspace.id,
          broadcastId: input.id,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        }),
    ),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/broadcasts/{id}",
      summary: "Delete broadcast",
      description:
        "Soft-deletes the broadcast. A broadcast that is currently sending cannot be deleted.",
      successStatus: 204,
      tags: ["Broadcasts"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Broadcast id. Get it from `broadcasts.list`.",
        ),
      }),
    )
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      // `softDeleteBroadcasts` is a bulk method: it reports skipped ids via
      // `deletedCount < requestedCount` rather than throwing, because a
      // partially-applied bulk delete is still a success. A single-id REST
      // DELETE is a different contract — returning 204 for an id that was
      // nonexistent, foreign, already deleted, or still `sending` would tell
      // the caller the broadcast is gone while it keeps delivering. Mirrors
      // `sequenceService.delete`'s `findOrFail` and the products route's
      // pre-delete existence check.
      const { deletedCount } = await broadcastService.softDeleteBroadcasts({
        workspaceId: context.workspace.id,
        ids: [input.id],
      })
      if (deletedCount === 0) {
        throw notFoundException("Broadcast not found or cannot be deleted")
      }
    }),
}
