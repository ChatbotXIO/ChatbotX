import { flowJsonSchema } from "@chatbotx.io/mini-app"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { publicListRequest, publicListResponse } from "@/lib/public-api/list"
import {
  deleteWhatsappFlowsField,
  MINI_APP_BULK_DELETE_MAX_IDS,
  miniAppName,
  publishTargetWhatsappId,
} from "./action"

const miniAppId = zodBigintAsString().describe(
  "Mini App id. Get it from `miniApps.list`.",
)

const flowJsonInput = flowJsonSchema.describe(
  "WhatsApp Flow JSON (Meta's format, e.g. `{ version, screens: [{ id, title, terminal, layout: { type: 'SingleColumnLayout', children: [...] } }] }`). Only endpoint-less Flows are accepted: actions `navigate`, `complete` and `open_url`; `complete` payloads are regenerated from the inputs, so any payload you send is ignored. `terminal` is derived too: a screen is terminal exactly when it has a `complete` action. Exported as Flow JSON version 7.3.",
)

const customFieldMappingsInput = z
  .record(z.string(), zodBigintAsString().nullable())
  .describe(
    "Input `name` → custom field id (get ids from `customFields.list`); `null` removes a mapping. When a contact submits the public link, mapped answers are saved to their custom fields; PhotoPicker/DocumentPicker inputs save their files' public URLs comma-separated and need a shortText/longText field. Names not listed keep their current mapping.",
  )

export const miniAppIssuePublicResource = z.object({
  code: z
    .string()
    .describe(
      "Issue code, e.g. `property_too_long`, `navigate_target_missing`.",
    ),
  severity: z
    .enum(["error", "warning"])
    .describe("Errors block publishing to WhatsApp; warnings do not."),
  screenId: z
    .string()
    .optional()
    .describe("Flow JSON screen id the issue is on."),
  path: z
    .string()
    .optional()
    .describe(
      "JSON path of the component, e.g. `screens[0].layout.children[2]`.",
    ),
  property: z
    .string()
    .optional()
    .describe("Component property the issue is about."),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
})

export const miniAppValidationPublicResponse = z.object({
  valid: z
    .boolean()
    .describe("True when the Flow has no errors (warnings allowed)."),
  issues: z.array(miniAppIssuePublicResource),
})

const publicationResource = z.object({
  integrationWhatsappId: z
    .string()
    .describe("WhatsApp number (integration) the Flow is published on."),
  status: z
    .string()
    .describe(
      "Meta Flow status: DRAFT, PUBLISHED, DEPRECATED, BLOCKED or THROTTLED.",
    ),
  whatsappFlowId: z
    .string()
    .nullable()
    .describe(
      "Id in `whatsappFlows.list`; use it in a Send WhatsApp Flow step or template button.",
    ),
  publishedAt: z.date().nullable(),
})

export const miniAppSummaryPublicResource = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z
    .boolean()
    .describe("Disabled Mini Apps cannot be opened from their public link."),
  submissionsCount: z
    .number()
    .int()
    .describe("Answers received through the public link."),
  publicUrl: z
    .string()
    .describe(
      "Short public link that renders the Mini App on the web, for any channel: `<origin>/ma/{{mini_app_code:<id>}}`. Send it from a flow as-is: the variable is filled per contact with a 10-character code and the link redirects to the Mini App with a signed token, so answers are attributed; opened elsewhere it works anonymously. In a Messenger template URL button, use the Mini App button instead (it needs the token form).",
    ),
  fullPublicUrl: z
    .string()
    .describe(
      "The same Mini App as a full link, `<origin>/mini-apps?id=<id>&token={{mini_app_token}}`: the token itself ends the URL, as a Messenger template URL button requires. Prefer `publicUrl` in messages.",
    ),
  createdAt: z.date(),
  updatedAt: z.date(),
})

export const miniAppPublicResource = miniAppSummaryPublicResource.extend({
  flowJson: z
    .record(z.string(), z.unknown())
    .describe("The Mini App as WhatsApp Flow JSON 7.3."),
  customFieldMappings: z
    .record(z.string(), z.string())
    .describe("Input `name` → custom field id its answer is saved to."),
  validation: miniAppValidationPublicResponse,
  publications: z.array(publicationResource),
})

export const listMiniAppsPublicRequest = publicListRequest.extend({
  name: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Case-insensitive substring match against the name."),
})

export const listMiniAppsPublicResponse = publicListResponse(
  miniAppSummaryPublicResource,
)

export const createMiniAppPublicRequest = z.object({
  name: miniAppName,
  flowJson: flowJsonInput
    .optional()
    .describe(
      "WhatsApp Flow JSON as in `miniApps.validate`. Omit it to start from a one-screen starter (a heading and a Complete button), like the builder's Create button.",
    ),
  customFieldMappings: customFieldMappingsInput.optional(),
})

export const updateMiniAppPublicRequest = z.object({
  id: miniAppId,
  name: miniAppName.optional(),
  enabled: z.boolean().optional().describe("Whether the public link works."),
  flowJson: flowJsonInput.optional(),
  customFieldMappings: customFieldMappingsInput.optional(),
})

export const miniAppIdPublicRequest = z.object({ id: miniAppId })

export const deleteMiniAppPublicRequest = z.object({
  id: miniAppId,
  deleteWhatsappFlows: deleteWhatsappFlowsField,
})

export const deleteMiniAppsPublicRequest = z.object({
  ids: z
    .array(miniAppId)
    .min(1)
    .max(MINI_APP_BULK_DELETE_MAX_IDS)
    .describe(
      `Ids of the Mini Apps to delete, at most ${MINI_APP_BULK_DELETE_MAX_IDS} per call.`,
    ),
  deleteWhatsappFlows: deleteWhatsappFlowsField,
})

/** What happened to one WhatsApp Flow when its Mini App was deleted. */
export const WHATSAPP_FLOW_REMOVAL_OUTCOMES = [
  "deleted",
  "deprecated",
  "missing",
  "skipped",
  "failed",
] as const
export type WhatsappFlowRemovalOutcome =
  (typeof WHATSAPP_FLOW_REMOVAL_OUTCOMES)[number]

export const deleteMiniAppsPublicResponse = z.object({
  deletedCount: z
    .number()
    .int()
    .describe(
      "Mini Apps actually deleted; ids outside the workspace are not counted.",
    ),
  whatsappFlows: z
    .array(
      z.object({
        miniAppId: z.string().describe("The deleted Mini App."),
        integrationWhatsappId: z
          .string()
          .describe("The WhatsApp number the Flow was published on."),
        flowId: z.string().describe("Meta's Flow id."),
        outcome: z
          .enum(WHATSAPP_FLOW_REMOVAL_OUTCOMES)
          .describe(
            "`deleted`: draft Flow deleted. `deprecated`: published Flow deprecated, it can no longer be sent. `missing`: the Flow was already gone. `skipped`: already deprecated. `failed`: Meta refused or could not be reached (see `error`); the Flow is unchanged on Meta and must be removed in WhatsApp Manager.",
          ),
        error: z
          .string()
          .optional()
          .describe("Why it failed; only on `failed`."),
      }),
    )
    .describe(
      "One entry per WhatsApp publication; empty unless `deleteWhatsappFlows` was true.",
    ),
})

export const miniAppFlowJsonPublicResponse = z
  .record(z.string(), z.unknown())
  .describe("WhatsApp Flow JSON 7.3: `{ version, screens: [...] }`.")

export const validateMiniAppPublicRequest = z.object({
  flowJson: flowJsonInput,
})

export const publishMiniAppPublicRequest = z.object({
  id: miniAppId,
  integrationWhatsappId: publishTargetWhatsappId,
})

export const miniAppWhatsappPublicRequest = z.object({
  id: miniAppId,
  integrationWhatsappId: zodBigintAsString().describe(
    "WhatsApp number the Mini App was pushed to (the WhatsApp channel id). See `publications` in `miniApps.get`.",
  ),
})

export const miniAppWhatsappPublishPublicResponse = z.object({
  status: z
    .string()
    .describe("Meta Flow status after the call: DRAFT or PUBLISHED, mostly."),
  published: z.boolean(),
  whatsappFlowId: z.string().nullable(),
  validationErrors: z
    .array(z.unknown())
    .describe("Meta's validation errors, if any."),
})

export const miniAppWhatsappPreviewPublicResponse = z.object({
  previewUrl: z
    .string()
    .nullable()
    .describe(
      "Meta's web preview of the Flow, drafts included. Temporary: fetch a new one each time.",
    ),
  expiresAt: z
    .string()
    .nullable()
    .describe("When Meta stops serving `previewUrl`."),
})

export const deleteMiniAppWhatsappDraftPublicResponse = z.object({
  outcome: z
    .enum(["deleted", "missing"])
    .describe(
      "`deleted` (or `missing` when Meta no longer had it) removes the Mini App from that number.",
    ),
})

export const listMiniAppSubmissionsPublicRequest = publicListRequest.extend({
  id: miniAppId,
})

export const listMiniAppSubmissionsPublicResponse = publicListResponse(
  z.object({
    id: z.string(),
    contactId: z
      .string()
      .nullable()
      .describe(
        "Contact the answers are attributed to, when the link carried a token.",
      ),
    answers: z
      .record(z.string(), z.unknown())
      .describe(
        "Answers keyed by input `name`. A PhotoPicker/DocumentPicker answer is an array of `{ uploadId, url, name, mimeType, size }`, where `url` is the file's public URL.",
      ),
    createdAt: z.date(),
  }),
)
