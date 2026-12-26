import {
  type ChannelIntegrationChannel,
  channelIntegrationChannels,
  channelIntegrationService,
  coexistService,
  integrationWhatsappService,
  messengerIntegrationService,
} from "@chatbotx.io/business"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import { capiDatasetIdSchema } from "@chatbotx.io/business/meta-conversions/dataset-id"
import { routingRolesSnapshotSchema } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  CAPI_TEST_MESSAGING_ID_MAX_LENGTH,
  metaCapiTestEventCodeSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { assertConversionEventsSendNotRateLimited } from "@/features/conversions/lib/rate-limit"
import { triggerSync as triggerWhatsappCoexistSync } from "@/features/integration-whatsapp/lib/coexist-trigger-sync"
import { syncWhatsappRoutingRoles } from "@/features/integration-whatsapp/lib/routing-roles"
import {
  connectCustomCapiFor,
  disconnectCapiFor,
  provisionCapiDatasetFor,
  saveCapiDataset,
  saveCapiTestEventCodeFor,
  sendCapiTestEventFor,
  throwCapiTestEventRefusal,
} from "@/features/meta-conversions/lib/capi-operations"
import { customConnectionBudget } from "@/features/meta-conversions/lib/custom-connection-budget"
import {
  possibleErrorsOnConnectingCustomCapi,
  possibleErrorsOnTestingConversionsDestination,
} from "@/features/meta-conversions/lib/error-sets"
import { customCapiConnectionFields } from "@/features/meta-conversions/schema/custom-connection"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSettingCapiDataset,
  possibleErrorsOnSettingCoexist,
  possibleErrorsOnSyncingRoutingRoles,
} from "@/lib/orpc/orpc-error-helper"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"
import { resolveSenderForCaller } from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  channelIntegrationIdRequest,
  channelIntegrationResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")
// Replacing a destination's Meta credential is a Conversions capability, not a
// channel setting: it needs the `ads` scope, with a full-access token.
const adsTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const channelListOperations: Record<ChannelIntegrationChannel, string> = {
  whatsapp: "whatsappChannels.list",
  messenger: "messengerChannels.list",
  instagram: "instagramChannels.list",
  tiktok: "tiktokChannels.list",
  zalo: "zaloChannels.list",
}

const channelLabels: Record<ChannelIntegrationChannel, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
  zalo: "Zalo",
  tiktok: "TikTok",
}

/**
 * Read routes (`list`, `get`) for one channel's integrations, mounted under
 * its `/v1/<channel>-channels` path. Never exposes credentials.
 */
export const createChannelReadRoutes = (channel: ChannelIntegrationChannel) => {
  const label = channelLabels[channel]
  const basePath = `/v1/${channel}-channels` as const
  return {
    list: workspaceTokenAuthAPI
      .route({
        method: "GET",
        path: basePath,
        summary: `List ${label} channels`,
        description: `Lists the connected ${label} channels of this workspace with the ids other routes need (integration id, inbox id, account id). Credentials are never returned.`,
        tags: ["Channels"],
      })
      .output(z.array(channelIntegrationResource))
      .errors(possibleErrorsOnListingResource)
      .handler(
        async ({ context }) =>
          await channelIntegrationService.list({
            workspaceId: context.workspace.id,
            channel,
          }),
      ),
    get: workspaceTokenAuthAPI
      .route({
        method: "GET",
        path: `${basePath}/{id}`,
        summary: `Get ${label} channel`,
        description: `Returns one connected ${label} channel. Find its id with the list route.`,
        tags: ["Channels"],
      })
      .input(channelIntegrationIdRequest)
      .output(channelIntegrationResource)
      .errors(possibleErrorsOnFindingResource)
      .handler(
        async ({ context, input }) =>
          await channelIntegrationService.get({
            workspaceId: context.workspace.id,
            channel,
            id: input.id,
          }),
      ),
  }
}

type HandoverResumeFlowChannel = Extract<
  ChannelIntegrationChannel,
  "whatsapp" | "messenger"
>

type HandoverResumeFlowUpdater = (input: {
  id: string
  workspaceId: string
  handoverResumeFlowId: string | null
}) => Promise<void>

// Channels whose conversation routing can resume a flow when a partner hands
// a conversation back; each service validates the flow is an active flow of
// the workspace.
const handoverResumeFlowUpdaters: Record<
  HandoverResumeFlowChannel,
  HandoverResumeFlowUpdater
> = {
  whatsapp: (input) =>
    integrationWhatsappService.updateHandoverResumeFlow(input),
  messenger: (input) =>
    messengerIntegrationService.updateHandoverResumeFlow(input),
}

/**
 * `PATCH /v1/<channel>-channels/{id}/handover-resume-flow`: sets or clears the
 * flow that runs when a partner hands a conversation back to this app. The
 * builder gates this on super admin; a token has no member, so the `channels`
 * scope replaces that check.
 */
export const createHandoverResumeFlowRoute = (
  channel: HandoverResumeFlowChannel,
) => {
  const label = channelLabels[channel]
  const listOperation = channelListOperations[channel]
  return {
    updateHandoverResumeFlow: workspaceTokenAuthAPI
      .route({
        method: "PATCH",
        path: `/v1/${channel}-channels/{id}/handover-resume-flow` as const,
        summary: `Set ${label} handover resume flow`,
        description: `Sets or clears the flow that runs when a partner app (e.g. Meta AI) hands a ${label} conversation back to this app. Pass \`handoverResumeFlowId: null\` to clear it, in which case the handover only shows its context. The flow must be an active flow of this workspace; find it with \`flows.list\`.`,
        successStatus: 204,
        tags: ["Channels"],
      })
      .input(
        z.object({
          id: zodBigintAsString().describe(
            `${label} channel (integration) id. Get it from \`${listOperation}\`.`,
          ),
          handoverResumeFlowId: zodBigintAsString()
            .nullable()
            .describe("Flow to run after a handover, or null to clear."),
        }),
      )
      .errors(possibleErrorsOnMutatingResource)
      .handler(async ({ context, input }) => {
        await handoverResumeFlowUpdaters[channel]({
          id: input.id,
          workspaceId: context.workspace.id,
          handoverResumeFlowId: input.handoverResumeFlowId,
        })
      }),
  }
}

// The stored snapshot's own schema, with OpenAPI descriptions for agents.
const routingRolesSnapshotResource = routingRolesSnapshotSchema
  .extend({
    enabled: routingRolesSnapshotSchema.shape.enabled.describe(
      "False when Meta says Conversation Routing is not enabled for the number.",
    ),
    roles: routingRolesSnapshotSchema.shape.roles.describe(
      "This app's routing roles on the number: calls, ctwa, customer_service, escalation, marketing, utility. Only `escalation` may take a thread (`conversations.threadControl` with `take`).",
    ),
    isStandby: routingRolesSnapshotSchema.shape.isStandby.describe(
      "Whether the business granted this app standby (listen-only) access to conversations it does not own.",
    ),
    checkedAt: routingRolesSnapshotSchema.shape.checkedAt.describe(
      "ISO time Meta was last asked.",
    ),
  })
  .describe("This app's Conversation Routing roles as Meta last reported them.")

const whatsappChannelIdInput = z.object({
  id: zodBigintAsString().describe(
    `WhatsApp channel (integration) id. Get it from \`${channelListOperations.whatsapp}\`.`,
  ),
})

/**
 * Conversation Routing roles of a WhatsApp number: `GET` reads the stored
 * snapshot, `POST .../sync` asks Meta (`GET /{phone_number_id}/routing_roles`)
 * and stores the answer. Same lib as the builder's settings card.
 */
export const createWhatsappRoutingRolesRoutes = () => ({
  getRoutingRoles: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/whatsapp-channels/{id}/routing-roles",
      summary: "Get WhatsApp routing roles",
      description:
        "Returns this app's Conversation Routing roles on a WhatsApp number as last checked (`roles`, `isStandby`, `enabled`, `checkedAt`), or `null` when they were never checked — call `whatsappChannels.syncRoutingRoles` then. Roles are assigned by the business in Meta Business Suite, never by this app.",
      tags: ["Channels"],
    })
    .input(whatsappChannelIdInput)
    .output(routingRolesSnapshotResource.nullable())
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await integrationWhatsappService.findRoutingRoles({
          id: input.id,
          workspaceId: context.workspace.id,
        }),
    ),
  syncRoutingRoles: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/whatsapp-channels/{id}/routing-roles/sync",
      summary: "Sync WhatsApp routing roles",
      description:
        "Asks Meta which Conversation Routing roles this app holds on a WhatsApp number, stores the answer and returns it. Use it after the business changes routing in Meta Business Suite. A Meta failure returns `routingRolesUnavailable` and keeps the previous answer.",
      tags: ["Channels"],
    })
    .input(whatsappChannelIdInput)
    .output(routingRolesSnapshotResource)
    .errors(possibleErrorsOnSyncingRoutingRoles)
    .handler(
      async ({ context, input }) =>
        await syncWhatsappRoutingRoles({
          workspaceId: context.workspace.id,
          integrationWhatsappId: input.id,
        }),
    ),
})

type CoexistChannel = Extract<
  ChannelIntegrationChannel,
  "whatsapp" | "messenger" | "instagram"
>

const coexistResponse = z.object({
  success: z.boolean(),
  runId: z.string().optional(),
  reason: z.string().optional(),
})

const coexistRunResource = z.object({
  id: z.string(),
  status: z
    .string()
    .describe(
      "init, running, waiting, succeeded, partial or failed (a live run is init, running or waiting). Error details stay in the builder.",
    ),
  startedAt: z.date().nullable(),
  finishedAt: z.date().nullable(),
  totalScan: z.number().describe("Items planned (e.g. conversations)."),
  currentScan: z.number().describe("Items processed so far."),
  currentStep: z.string().nullable().describe("Human-readable progress."),
  syncProgress: z
    .number()
    .describe("Meta's history progress, 0-100 (100 = Meta finished pushing)."),
  importedContactCount: z.number(),
  importedMessageCount: z.number(),
  skippedCount: z.number(),
  failedCount: z.number(),
})

const coexistStatusResponse = z.object({
  run: coexistRunResource
    .nullable()
    .describe("The newest sync run, or null if none has run yet."),
})

/**
 * `PUT /v1/<channel>-channels/{id}/coexist`: enables or disables coexistence
 * sync (history import) for a channel, through the same services as the
 * builder's toggle.
 */
export const createCoexistRoute = (
  // Zalo and TikTok personal have their own `*.getHistorySync` / `*.setHistorySync` procedures.
  channel: Exclude<CoexistChannel, "zaloPersonal">,
) => {
  const label = channelLabels[channel]
  const listOperation = channelListOperations[channel]
  return {
    getCoexistStatus: workspaceTokenAuthAPI
      .route({
        method: "GET",
        path: `/v1/${channel}-channels/{id}/coexist` as const,
        summary: `Get ${label} coexist sync status`,
        description: `Returns the newest history-sync run of a ${label} channel with its progress and counters, or \`run: null\` if it never ran. Poll it after \`${channel}Channels.setCoexist\` returned a \`runId\` (Messenger and Instagram only).`,
        tags: ["Channels"],
      })
      .input(
        z.object({
          id: zodBigintAsString().describe(
            `${label} channel (integration) id. Get it from \`${listOperation}\`.`,
          ),
        }),
      )
      .output(coexistStatusResponse)
      .errors(possibleErrorsOnFindingResource)
      .handler(async ({ context, input }) => {
        const base = {
          workspaceId: context.workspace.id,
          integrationId: input.id,
          channel,
        }
        if (!(await coexistService.findIntegrationForCoexist(base))) {
          throw notFoundException("Channel not found")
        }
        const run = await coexistService.findLatestRun(base)
        return { run: run ? coexistRunResource.parse(run) : null }
      }),

    setCoexist: workspaceTokenAuthAPI
      .route({
        method: "PUT",
        path: `/v1/${channel}-channels/{id}/coexist` as const,
        summary: `Set ${label} coexist sync`,
        description: `Turns coexistence history sync on or off for a ${label} channel. Enabling starts (or reuses) a sync run (\`runId\` is returned for Messenger and Instagram); \`aiReadsSyncedHistory\` lets the AI read the synced history (default false). Disabling stops active runs. Read the current state from \`${listOperation}\` (\`coexistEnabled\`).`,
        tags: ["Channels"],
      })
      .input(
        z.object({
          id: zodBigintAsString().describe(
            `${label} channel (integration) id. Get it from \`${listOperation}\`.`,
          ),
          enabled: z.boolean().describe("Whether coexist sync is on."),
          aiReadsSyncedHistory: z
            .boolean()
            .optional()
            .default(false)
            .describe("Only when enabling: let the AI read synced history."),
        }),
      )
      .output(coexistResponse)
      .errors(possibleErrorsOnSettingCoexist)
      .handler(async ({ context, input }) => {
        const base = {
          workspaceId: context.workspace.id,
          integrationId: input.id,
        }
        const result =
          channel === "whatsapp"
            ? await integrationWhatsappService.setCoexist({
                ...base,
                enabled: input.enabled,
                aiReadsSyncedHistory: input.aiReadsSyncedHistory,
                triggerSync: triggerWhatsappCoexistSync,
              })
            : await (input.enabled
                ? coexistService.enable({
                    ...base,
                    channel,
                    aiReadsSyncedHistory: input.aiReadsSyncedHistory,
                  })
                : coexistService.disable({ ...base, channel }))
        if (!result.success) {
          const cause = "cause" in result ? result.cause : "notFound"
          const reason = "reason" in result ? result.reason : undefined
          if (cause === "invalidAuth") {
            throw new ChatbotXException(
              "The channel's credentials are invalid: reconnect the channel.",
              "coexistInvalidAuth",
              409,
            )
          }
          if (cause === "triggerRejected" || cause === "triggerThrew") {
            // Coexist is already switched on and its run exists; Meta refused
            // the sync request, which the caller can retry.
            throw new ChatbotXException(
              `Coexist is on, but Meta did not start the sync (${typeof reason === "string" ? reason : cause}). Try again.`,
              "coexistSyncNotStarted",
              502,
            )
          }
          if (reason === "contact_import_running") {
            throw new ChatbotXException(
              "This page's contacts are still importing and its history sync follows by itself: wait for it.",
              "coexistContactImportRunning",
              409,
            )
          }
          throw notFoundException("Channel not found")
        }
        const runId = "runId" in result ? result.runId : undefined
        return {
          success: true,
          runId: typeof runId === "string" ? runId : undefined,
        }
      }),
  }
}

type CapiChannel = Extract<
  ChannelIntegrationChannel,
  "whatsapp" | "messenger" | "instagram"
>

const TEST_EVENT_CODE_PATTERN = /^[A-Za-z0-9_-]*$/

const capiSuccessResponse = z.object({ success: z.literal(true) })

/**
 * Meta Conversions API routes of a channel: dataset selection, the Events
 * Manager test event code and a sample test event, creating a dataset with the
 * channel's stored token, pasting a dataset and access token, and disconnecting.
 * Browser OAuth (the dedicated token) stays a browser step.
 */
export const createCapiRoutes = (channel: CapiChannel) => {
  const label = channelLabels[channel]
  const listOperation = channelListOperations[channel]
  const base = `/v1/${channel}-channels/{id}/capi` as const
  const idParam = z.object({
    id: zodBigintAsString().describe(
      `${label} channel (integration) id. Get it from \`${listOperation}\`.`,
    ),
  })
  return {
    setCapiDataset: workspaceTokenAuthAPI
      .route({
        method: "PUT",
        path: `${base}/dataset` as const,
        summary: `Set ${label} CAPI dataset`,
        description: `Sets the Meta dataset used for Conversions API events on a ${label} channel and reconnects a disconnected Conversions API. Pass \`datasetId\` to select an existing dataset: it is validated with Meta using the channel's token, then stored. Omit \`datasetId\` to have a dataset created (or the existing one reused) with the channel's stored token (the dedicated Conversions API token when one is connected). A Meta rejection (for example a missing CAPI permission) is returned as 400 with Meta's message; a successful call clears a disconnect (a rejection leaves it in place), but events are only sent when \`capiConnected\` reads true afterwards (WhatsApp, or a channel whose own token still has the permission); otherwise connect a dedicated token: with \`${channel}Channels.connectCustomCapi\` (a dataset id and access token from Events Manager) or from Conversions → Destinations in the builder (a browser OAuth step). Read \`datasetId\` and \`capiConnected\` from \`${listOperation}\`.`,
        successStatus: 204,
        tags: ["Channels"],
      })
      .input(
        idParam.extend({
          datasetId: capiDatasetIdSchema
            .optional()
            .describe(
              "Meta dataset (pixel) id from Events Manager. Omit to create one with the channel's stored token.",
            ),
        }),
      )
      .errors(possibleErrorsOnSettingCapiDataset)
      .handler(async ({ context, input }) => {
        const ref = {
          channel,
          workspaceId: context.workspace.id,
          integrationId: input.id,
        }
        if (input.datasetId) {
          await saveCapiDataset({ ...ref, datasetId: input.datasetId })
          return
        }
        await provisionCapiDatasetFor(ref)
      }),

    disconnectCapi: workspaceTokenAuthAPI
      .route({
        method: "DELETE",
        path: base,
        summary: `Disconnect ${label} CAPI`,
        description: `Stops sending Conversions API events for a ${label} channel. The saved dataset and test event code are kept and a dedicated token connected from Conversions is removed; \`capiConnected\` becomes false and \`capiDisconnected\` true in \`${listOperation}\`. \`${channel}Channels.setCapiDataset\` clears the disconnect, but sending resumes only if \`capiConnected\` reads true afterwards (WhatsApp, or a channel whose own token still has the permission); otherwise connect a new dedicated token with \`${channel}Channels.connectCustomCapi\` or from Conversions → Destinations in the builder. Nothing is deleted at Meta.`,
        successStatus: 204,
        tags: ["Channels"],
      })
      .input(idParam)
      .errors(possibleErrorsOnDeletingResource)
      .handler(async ({ context, input }) => {
        await disconnectCapiFor({
          channel,
          workspaceId: context.workspace.id,
          integrationId: input.id,
        })
      }),

    setCapiTestEventCode: workspaceTokenAuthAPI
      .route({
        method: "PUT",
        path: `${base}/test-event-code` as const,
        summary: `Set ${label} CAPI test event code`,
        description: `Sets (or clears with null) the Events Manager test_event_code. While it is set, every Conversions API event of this channel also appears in Test Events. Meta receives these events for real and may use them for targeting and ad measurement. Use codes only for testing and clear the code before production sends. To test one event without changing the channel's mode, pass \`testEventCode\` to \`${channel}Channels.sendCapiTestEvent\` instead; Conversions → Destinations in the builder does the same.`,
        successStatus: 204,
        tags: ["Channels"],
      })
      .input(
        idParam.extend({
          testEventCode: z
            .string()
            .trim()
            .max(64)
            .regex(TEST_EVENT_CODE_PATTERN)
            .nullable()
            .describe(
              "The Test Events code (e.g. TEST12345); null or empty clears it.",
            ),
        }),
      )
      .errors(possibleErrorsOnMutatingResource)
      .handler(async ({ context, input }) => {
        await saveCapiTestEventCodeFor({
          channel,
          workspaceId: context.workspace.id,
          integrationId: input.id,
          testEventCode: input.testEventCode?.length
            ? input.testEventCode
            : null,
        })
      }),

    sendCapiTestEvent: workspaceTokenAuthAPI
      .route({
        method: "POST",
        path: `${base}/test-event` as const,
        summary: `Send ${label} CAPI test event`,
        description: `Posts one sample ViewContent (no value) to Meta so it shows up under Events Manager → Test events, and returns the \`contactId\` it was attributed to. This is a real send to Meta and may affect targeting and ad measurement. Use test codes only for testing. Pass \`testEventCode\` (the code Events Manager shows under Test events): it is used for this call only, is never stored and never changes the channel's own test mode. You choose the customer: pass \`contact\` (\`id:…\`, \`phone:…\` or \`email:…\`, from \`contacts.list\`) or \`messagingId\` (a phone number, PSID or IGSID; it wins over \`contact\`). One of the two is required: with neither, nothing is sent and the call fails with \`sampleCustomerRequired\`; no customer is ever picked for you. A \`contact\` must have a conversation on this channel that Meta can match (a WhatsApp customer needs a click-to-WhatsApp ad click; a Messenger or Instagram customer needs a numeric page-scoped / IG-scoped chat id, so a contact created by an Inbound Webhook or import is refused), else \`contactNoConversation\`, and nothing is sent. A \`messagingId\` that is not numeric on Messenger or Instagram is refused as \`invalidMessagingId\`. A member limited to assigned contacts can only name one of their own. No messaging id is ever returned. Needs a connected Conversions API; if the channel has no dataset yet, one is created at Meta and saved first, exactly as in the builder. Deprecated: a call without \`testEventCode\` still uses the test code saved with \`${channel}Channels.setCapiTestEventCode\` and fails without one.`,
        tags: ["Channels"],
      })
      .input(
        idParam.extend({
          testEventCode: metaCapiTestEventCodeSchema
            .optional()
            .describe(
              "The code Events Manager shows under Test events, for this call only: never stored. Omit only to use the deprecated saved Page-wide code.",
            ),
          contact: publicContactIdentifier
            .optional()
            .describe(
              "The customer to attribute the sample to: `id:…`, `phone:…` or `email:…`. Get ids from `contacts.list`. Required unless you pass `messagingId`.",
            ),
          messagingId: z
            .string()
            .trim()
            .min(1)
            .max(CAPI_TEST_MESSAGING_ID_MAX_LENGTH)
            .optional()
            .describe(
              "Alternative to `contact`: the customer's messaging id (phone number, PSID or IGSID). Wins over `contact` when both are sent. One of the two is required.",
            ),
        }),
      )
      .output(
        capiSuccessResponse.extend({
          contactId: zodBigintAsString()
            .nullable()
            .describe(
              "The contact the sample was attributed to (`contacts.get`); null when you passed `messagingId`, which names no contact.",
            ),
        }),
      )
      .errors(possibleErrorsOnTestingConversionsDestination)
      .handler(async ({ context, input }) => {
        await assertConversionEventsSendNotRateLimited(
          context.workspace.id,
          context.resHeaders,
        )
        try {
          const { contactId } = await sendCapiTestEventFor({
            channel,
            workspaceId: context.workspace.id,
            integrationId: input.id,
            testEventCode: input.testEventCode,
            messagingId: input.messagingId,
            contact: input.contact,
          })
          return { success: true as const, contactId }
        } catch (error) {
          throwCapiTestEventRefusal(error)
        }
      }),

    connectCustomCapi: adsTokenAuthAPI
      .route({
        method: "PUT",
        path: `${base}/custom-connection` as const,
        // Replaces the destination's Meta credential, so an agent confirms first.
        spec: mcpSpec({ hitlPolicy: "confirm_destructive" }),
        summary: `Connect ${label} CAPI with dataset ID and access token`,
        description: `Connects a ${label} channel to Meta Conversions API with the two values Events Manager shows: a dataset ID and a Conversions API access token. The pair is checked with Meta first; if Meta refuses it the call fails with \`invalidToken\` and nothing is stored. Otherwise the dataset and the encrypted token are saved together and a disconnect is cleared. This can replace the destination's Meta credential, so it needs a full-access token with the \`ads\` scope; a read-only token is refused. The token is stored encrypted and is never returned, logged or written to the audit trail, which records who connected which destination and whether it worked. A workspace may try 5 times a minute (\`rateLimited\`). An Instagram channel connected with Instagram Business Login has no Conversions API (\`channelUnsupported\`). Read \`datasetId\` and \`capiConnected\` afterwards from \`${listOperation}\`; disconnect with \`${channel}Channels.disconnectCapi\`.`,
        tags: ["Channels"],
      })
      .input(idParam.extend(customCapiConnectionFields))
      .output(
        z.object({
          datasetId: z.string().describe("The dataset now connected."),
          capiConnected: z
            .literal(true)
            .describe("Events are sent to this dataset from now on."),
        }),
      )
      .errors(possibleErrorsOnConnectingCustomCapi)
      .handler(
        async ({ context, input }) =>
          await connectCustomCapiFor({
            channel,
            workspaceId: context.workspace.id,
            integrationId: input.id,
            datasetId: input.datasetId,
            accessToken: input.accessToken,
            actor: {
              userId: resolveSenderForCaller(context)?.id,
              apiCredentialId: context.apiCredentialId,
            },
            spendBudget: customConnectionBudget(
              context.workspace.id,
              context.resHeaders,
            ),
          }),
      ),
  }
}

export const channelIntegrationsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/channel-integrations",
      summary: "List channel integrations",
      description:
        "Lists connected WhatsApp, Messenger, Instagram, Zalo and TikTok channels with the ids other routes need (integration id, inbox id, account id, CAPI and tag-sync state). Pass `channel` to narrow. Credentials are never returned.",
      tags: ["Channels"],
    })
    .input(
      z.object({
        channel: channelIntegrationChannels
          .optional()
          .describe("Only this channel. Omit for every connected channel."),
      }),
    )
    .output(z.array(channelIntegrationResource))
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await channelIntegrationService.list({
          workspaceId: context.workspace.id,
          channel: input.channel,
        }),
    ),
}
