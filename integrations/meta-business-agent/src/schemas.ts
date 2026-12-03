import { z } from "zod"

const nullishString = z.string().nullish()

const agentChannelSchema = z.enum([
  "email",
  "instagram",
  "line",
  "messenger",
  "sms",
  "tiktok",
  "unknown",
  "webchat",
  "whatsapp",
])

export const eligibilitySchema = z.object({
  is_eligible: z.boolean(),
  ineligibility_reason: nullishString,
})
export type Eligibility = z.infer<typeof eligibilitySchema>

export const onboardingSchema = z.object({ agent_id: z.string() })
export type Onboarding = z.infer<typeof onboardingSchema>

const aiAudienceSchema = z.enum(["ALLOWLISTED_ONLY", "EVERYONE"])
export type AiAudience = z.infer<typeof aiAudienceSchema>

const handoffSettingsSchema = z.object({
  enabled: z.boolean(),
  message: nullishString,
  message_selection: z.enum(["DEFAULT", "AGENT", "CUSTOM"]).nullish(),
})

const followupSettingsSchema = z.object({
  enabled: z.boolean(),
  followup_interval_in_seconds: z.number().nullish(),
  message: nullishString,
})

/** The only intervals Meta accepts; `0` switches follow-up off. */
export const FOLLOWUP_INTERVALS_SECONDS = [
  0, 300, 900, 1800, 3600, 7200, 28_800, 86_400,
] as const
const followupIntervalSchema = z.literal(FOLLOWUP_INTERVALS_SECONDS)

/**
 * What we send. Meta omits the whole `followup` object once it is off, so an
 * enable always carries the interval and the message (nothing is recoverable).
 */
export const followupOffSchema = z.object({ enabled: z.literal(false) })
export const followupOnSchema = z.object({
  enabled: z.literal(true),
  followup_interval_in_seconds: followupIntervalSchema,
  message: z.string().optional(),
})
export type FollowupOn = z.infer<typeof followupOnSchema>
export const followupPatchSchema = z.discriminatedUnion("enabled", [
  followupOffSchema,
  followupOnSchema,
])
export type FollowupPatch = z.infer<typeof followupPatchSchema>

const voiceSettingsSchema = z.object({
  status: z.enum(["DISABLED", "ENABLED"]),
  rollout_percentage: z.number().nullish(),
})

export const agentSettingsSchema = z.object({
  agent_id: z.string(),
  channel: agentChannelSchema,
  rollout: z.object({ enabled: z.boolean() }),
  handoff: handoffSettingsSchema.nullish(),
  followup: followupSettingsSchema.nullish(),
  ai_audience: aiAudienceSchema.nullish(),
  voice: voiceSettingsSchema.nullish(),
  never_say_phrases: z.array(z.string()).nullish(),
})
export type AgentSettings = z.infer<typeof agentSettingsSchema>

/** `GET agent_config/settings` returns an array; empty means no agent yet. */
export const agentSettingsListSchema = z.array(agentSettingsSchema)

/** Partial `PUT agent_config/settings` body: omitted fields keep their value. */
export type AgentSettingsPatch = {
  rollout?: { enabled: boolean }
  ai_audience?: AiAudience
  handoff?: z.input<typeof handoffSettingsSchema>
  followup?: FollowupPatch
  voice?: z.input<typeof voiceSettingsSchema>
  never_say_phrases?: string[]
}

const uiComponentSourceSchema = z.enum(["ui_skill", "builtin"])

/** Fields every rich message carries; its content sits under the key named like its type. */
const uiComponentBase = {
  id: nullishString,
  source: uiComponentSourceSchema,
}

const uiCardImageSchema = { image_url: z.string(), card_text: z.string() }

const catalogMessageContentSchema = z.object({
  body_text: z.string(),
  footer_text: nullishString,
  thumbnail_product_retailer_id: nullishString,
})
const ctaUrlContentSchema = z.object({
  body_text: z.string(),
  button_label_text: z.string(),
  button_url: z.string(),
  header_media_url: nullishString,
  footer_text: nullishString,
  payment_link_preview: z.boolean().nullish(),
})
const documentContentSchema = z.object({
  document_url: z.string(),
  filename: nullishString,
  caption: nullishString,
})
const multiProductContentSchema = z.object({
  header_text: z.string(),
  body_text: z.string(),
  product_retailer_ids: z.array(z.string()),
  footer_text: nullishString,
})
const imageContentSchema = z.object({
  image_url: nullishString,
  image_id: nullishString,
  body_text: nullishString,
})
const interactiveListContentSchema = z.object({
  body_text: z.string(),
  button_text: z.string(),
  rows: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: nullishString,
    }),
  ),
})
const interactiveReplyButtonsContentSchema = z.object({
  body_text: z.string(),
  header_media_url: nullishString,
  buttons: z.array(z.object({ id: nullishString, title: z.string() })),
})
const locationContentSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  name: nullishString,
  address: nullishString,
})
const locationRequestContentSchema = z.object({ body_text: z.string() })
const carouselQuickReplyContentSchema = z.object({
  body_text: z.string(),
  cards: z.array(
    z.object({
      id: nullishString,
      ...uiCardImageSchema,
      button_text: z.string(),
    }),
  ),
})
const carouselMultiQuickReplyContentSchema = z.object({
  body_text: z.string(),
  cards: z.array(
    z.object({
      id: nullishString,
      ...uiCardImageSchema,
      buttons: z.array(z.object({ button_text: z.string() })),
    }),
  ),
})
const carouselUrlContentSchema = z.object({
  body_text: z.string(),
  cards: z.array(
    z.object({
      ...uiCardImageSchema,
      image_id: nullishString,
      button_display_text: z.string(),
      button_url: z.string(),
    }),
  ),
})
const videoContentSchema = z.object({
  video_url: nullishString,
  video_id: nullishString,
  caption: nullishString,
})
const flowContentSchema = z.object({ flow_id: z.number() })

/** One schema per documented `component_type`; the content key matches the type. */
export const catalogMessageComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("catalog_message"),
  catalog_message: catalogMessageContentSchema.nullish(),
})
export const ctaUrlComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("cta_url"),
  cta_url: ctaUrlContentSchema.nullish(),
})
export const documentComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("document"),
  document: documentContentSchema.nullish(),
})
export const multiProductComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("multi_product"),
  multi_product: multiProductContentSchema.nullish(),
})
export const imageComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("image"),
  image: imageContentSchema.nullish(),
})
export const interactiveListComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("interactive_list"),
  interactive_list: interactiveListContentSchema.nullish(),
})
export const interactiveReplyButtonsComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("interactive_reply_buttons"),
  interactive_reply_buttons: interactiveReplyButtonsContentSchema.nullish(),
})
export const locationComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("location"),
  location: locationContentSchema.nullish(),
})
export const locationRequestComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("location_request"),
  location_request: locationRequestContentSchema.nullish(),
})
export const carouselQuickReplyComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("carousel_quick_reply"),
  carousel_quick_reply: carouselQuickReplyContentSchema.nullish(),
})
export const carouselMultiQuickReplyComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("carousel_multi_quick_reply"),
  carousel_multi_quick_reply: carouselMultiQuickReplyContentSchema.nullish(),
})
export const carouselUrlComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("carousel_url"),
  carousel_url: carouselUrlContentSchema.nullish(),
})
export const videoComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("video"),
  video: videoContentSchema.nullish(),
})
export const flowComponentSchema = z.object({
  ...uiComponentBase,
  component_type: z.literal("flow"),
  flow: flowContentSchema.nullish(),
})

const knownUiComponentSchema = z.discriminatedUnion("component_type", [
  catalogMessageComponentSchema,
  ctaUrlComponentSchema,
  documentComponentSchema,
  multiProductComponentSchema,
  imageComponentSchema,
  interactiveListComponentSchema,
  interactiveReplyButtonsComponentSchema,
  locationComponentSchema,
  locationRequestComponentSchema,
  carouselQuickReplyComponentSchema,
  carouselMultiQuickReplyComponentSchema,
  carouselUrlComponentSchema,
  videoComponentSchema,
  flowComponentSchema,
])

/**
 * A type Meta added after this schema, or a known type whose content we cannot
 * read: kept as `unsupported` (with the original type) rather than failing the
 * whole test reply.
 */
export const unsupportedUiComponentSchema = z
  .looseObject({
    component_type: z.string(),
    source: z.string().nullish(),
    id: nullishString,
  })
  .transform((component) => ({
    component_type: "unsupported" as const,
    original_type: component.component_type,
    source: component.source ?? null,
    id: component.id ?? null,
  }))

export const uiComponentSchema = z.union([
  knownUiComponentSchema,
  unsupportedUiComponentSchema,
])
export type UiComponent = z.infer<typeof uiComponentSchema>

export const testReplySchema = z.object({
  /** `<conversation_id>_<ms>`. */
  message_id: z.string(),
  agent_response: z.string(),
  conversation_id: z.string(),
  /** Seconds since epoch (conversation turns use milliseconds). */
  timestamp: z.number().nullish(),
  handoff_reason: nullishString,
  no_response_reason: nullishString,
  quick_replies: z.array(z.string()).nullish(),
  product_variant_ids: z.array(z.string()).nullish(),
  ui_components: z.array(uiComponentSchema).nullish(),
})
export type TestReply = z.infer<typeof testReplySchema>

const businessInfoContactSchema = z.object({
  email: nullishString,
  hours_of_operation: nullishString,
  address: nullishString,
})

const businessInfoFields = {
  payment_method: nullishString,
  return_policy: nullishString,
  purchase_info: nullishString,
  delivery_and_shipping: nullishString,
  business_description: nullishString,
  contact_info: businessInfoContactSchema.nullish(),
}
export const businessInfoSchema = z.object(businessInfoFields)
export type BusinessInfo = z.infer<typeof businessInfoSchema>

/** `PUT agent_config/business_info`: send every field, `""` clears (see `putBusinessInfo`). */
export type BusinessInfoInput = z.input<typeof businessInfoSchema>

export const faqSchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  created_at: z.number().nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
})
export type Faq = z.infer<typeof faqSchema>
export const faqListSchema = z.array(faqSchema)
export type FaqInput = { question: string; answer: string }

const skillStatusSchema = z.enum(["active", "pending_review", "blocked"])
export type SkillStatus = z.infer<typeof skillStatusSchema>

export const skillSchema = z.object({
  id: z.string(),
  skill: z.string(),
  channel: agentChannelSchema,
  title: nullishString,
  description: nullishString,
  created_at: z.number().nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
  status: skillStatusSchema.nullish(),
})
export type Skill = z.infer<typeof skillSchema>
export const skillListSchema = z.array(skillSchema)
/** Update sends only the changed fields. */
export type SkillInput = {
  title?: string
  description?: string
  skill?: string
}

const connectorAuthTypeSchema = z.enum([
  "OAUTH2",
  "OAUTH2_CLIENT_CREDENTIALS",
  "API_KEY",
  "BASIC",
  "CUSTOM",
  "NONE",
])

const apiKeyParamSchema = z.object({
  field_name: z.string(),
  /** Always `"********"` when read back; only ever a real value when we send it. */
  value: z.string(),
  prefix: nullishString,
})

const apiKeyConfigSchema = z.object({
  headers: z.array(apiKeyParamSchema).nullish(),
  query_params: z.array(apiKeyParamSchema).nullish(),
  body_params: z.array(apiKeyParamSchema).nullish(),
})
export type ApiKeyConfig = z.infer<typeof apiKeyConfigSchema>

/** What we send for OAuth client credentials. Meta never returns it (`auth_config: null`). */
export const oauthClientCredentialsInputSchema = z.object({
  token_url: z.string(),
  scopes_to_request: z.array(z.string()),
  token_request_content_type: z
    .enum(["application/x-www-form-urlencoded", "application/json"])
    .optional(),
  client_id: z.string(),
  client_secret: z.string(),
})
export type OauthClientCredentialsInput = z.infer<
  typeof oauthClientCredentialsInputSchema
>

const mcpToolSyncSchema = z.object({
  status: z.enum(["ERROR", "PENDING", "READY"]),
  last_attempted_at: z.number().nullish(),
  last_successful_at: z.number().nullish(),
  fingerprint: nullishString,
  tool_count: z.number().nullish(),
})
export type McpToolSync = z.infer<typeof mcpToolSyncSchema>

/** The private key is never returned; the certificate itself is public. */
const mtlsConfigSchema = z.object({
  has_certificate: z.boolean(),
  fingerprint: nullishString,
  expires_at: z.number().nullish(),
  subject: nullishString,
  client_certificate: nullishString,
  ca_certificate: nullishString,
})

const userAuthInjectionConfigSchema = z.object({
  location: z.enum(["body", "headers", "path", "query"]),
  field_name: z.string(),
  prefix: z.string(),
})
export type UserAuthInjectionConfig = z.infer<
  typeof userAuthInjectionConfigSchema
>

export const connectorSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  base_url: z.string(),
  auth_type: connectorAuthTypeSchema,
  connector_protocol: z.enum(["HTTP", "MCP"]).nullish(),
  connection_status: z.object({
    status: z.enum(["PENDING_OAUTH", "ACTIVE", "EXPIRED", "ERROR"]),
    error_message: nullishString,
  }),
  // Secret values come back masked; OAuth comes back as `null`. There is no
  // `requires_certificate` in the response: only `mtls_config` tells.
  auth_config: z
    .object({
      api_key: apiKeyConfigSchema.nullish(),
      oauth2_client_credentials: z.looseObject({}).nullish(),
    })
    .nullish(),
  mcp_tool_sync: mcpToolSyncSchema.nullish(),
  mtls_config: mtlsConfigSchema.nullish(),
  user_auth_injection_config: userAuthInjectionConfigSchema.nullish(),
})
export type Connector = z.infer<typeof connectorSchema>
export const connectorListSchema = z.array(connectorSchema)

/** Create and update (PUT) take the same body. Credentials are write-only. */
export type CreateConnectorInput = {
  name: string
  description: string
  base_url: string
  auth_type: "API_KEY" | "OAUTH2_CLIENT_CREDENTIALS" | "NONE"
  /** Cannot change after create. */
  connector_protocol?: "HTTP" | "MCP"
  auth_config?: {
    api_key?: ApiKeyConfig
    oauth2_client_credentials?: OauthClientCredentialsInput
  }
  user_auth_injection_config?: UserAuthInjectionConfig
  requires_certificate?: boolean
}
export type UpdateConnectorInput = CreateConnectorInput

/** `POST upsertCertificate` body. */
export const connectorCertificateInputSchema = z.object({
  client_certificate: z.string(),
  client_key: z.string(),
  ca_certificate: z.string().optional(),
})
export type ConnectorCertificateInput = z.infer<
  typeof connectorCertificateInputSchema
>

/** `GET logs` query; times are Unix seconds, at most 7 days back and apart. */
export type ConnectorLogsQuery = {
  start_time?: number
  end_time?: number
  /** 1-1000. */
  limit?: number
  tool_id?: string
  include_stats?: boolean
  summary_only?: boolean
  /** 1-50, with `summary_only`. */
  top_n?: number
}

const connectorLogEntrySchema = z.object({
  event_time: nullishString,
  failure_code_name: nullishString,
  error_message: nullishString,
  tool_name: nullishString,
  occurrences: z.number().nullish(),
  last_seen: nullishString,
})
export type ConnectorLogEntry = z.infer<typeof connectorLogEntrySchema>

export const connectorLogsSchema = z.object({
  data: z.array(connectorLogEntrySchema),
  stats: z
    .object({
      start_count: z.number(),
      success_count: z.number(),
      exception_count: z.number(),
      success_rate: z.number(),
      avg_latency_s: z.number(),
      p95_latency_s: z.number(),
      p99_latency_s: z.number(),
      time_window_seconds: z.number(),
    })
    .nullish(),
})
export type ConnectorLogs = z.infer<typeof connectorLogsSchema>

/** The macros Meta fills in from the conversation. */
export const TOOL_BINDING_MACROS = [
  "WHATSAPP_PHONE_NUMBER",
  "WHATSAPP_PHONE_NUMBER_NATIONAL",
  "WHATSAPP_IDENTITY_HASH",
  "WHATSAPP_CURRENT_STATUS_ID",
  "WHATSAPP_BSUID",
  "USER_MESSAGE",
  "WHATSAPP_CONVERSATION_ID",
  "WHATSAPP_MESSAGE_ID",
  "INSTAGRAM_IGSID",
  "INSTAGRAM_CONVERSATION_ID",
  "REQUEST_ID",
] as const

export const defaultBindingSchema = z.object({
  kind: z.literal("default"),
  /** A string whatever the node type; Meta converts it. */
  value: z.string(),
})
export const macroBindingSchema = z.object({
  kind: z.literal("macro"),
  macro: z.enum(TOOL_BINDING_MACROS),
})
export type MacroBinding = z.infer<typeof macroBindingSchema>
export const toolBindingSchema = z.discriminatedUnion("kind", [
  defaultBindingSchema,
  macroBindingSchema,
])
export type ToolBinding = z.infer<typeof toolBindingSchema>

const parameterNodeSchema = z.object({
  type: z.enum(["string", "integer", "number", "boolean"]),
  description: nullishString,
  required: z.boolean().nullish(),
  binding: toolBindingSchema.nullish(),
})

/**
 * Nested nodes are strings: `items` and each value of `properties` hold a
 * body node serialized as JSON.
 */
const bodyNodeSchema = z.object({
  type: z.enum(["object", "array", "string", "integer", "number", "boolean"]),
  description: nullishString,
  required: z.array(z.string()).nullish(),
  properties: z.record(z.string(), z.string()).nullish(),
  items: nullishString,
  binding: toolBindingSchema.nullish(),
})

const requestBodyDefinitionSchema = z.object({
  content_type: z.literal("application/json"),
  params: z.record(z.string(), bodyNodeSchema),
  required: z.array(z.string()).nullish(),
})

const requestDefinitionSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]),
  path: z.string(),
  path_parameters: z.record(z.string(), parameterNodeSchema).nullish(),
  query_parameters: z.record(z.string(), parameterNodeSchema).nullish(),
  headers: z.record(z.string(), parameterNodeSchema).nullish(),
  body: requestBodyDefinitionSchema.nullish(),
})
export type RequestDefinition = z.input<typeof requestDefinitionSchema>

const userAuthActionConfigSchema = z.object({
  user_action_tool_type: z.enum(["auth", "refresh"]),
  user_auth_token_path: z.string(),
  refresh_token_path: nullishString,
  expires_at_path: nullishString,
  expires_at_type: z.enum(["absolute", "relative_seconds"]).nullish(),
})
export type UserAuthActionConfig = z.infer<typeof userAuthActionConfigSchema>

/**
 * `kind` stays a string: only the public API ever writes a spec, and a kind
 * Meta adds later must not make a tool unreadable.
 */
const transformationSpecSchema = z.object({
  version: z.number(),
  steps: z.array(
    z.object({
      kind: z.string(),
      target: nullishString,
      params: nullishString,
    }),
  ),
})
export type TransformationSpec = z.infer<typeof transformationSpecSchema>

export const connectorToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  request_definition: requestDefinitionSchema,
  user_auth_required: z.boolean(),
  user_auth_action_config: userAuthActionConfigSchema.nullish(),
  transformation_spec: transformationSpecSchema.nullish(),
})
export type ConnectorTool = z.infer<typeof connectorToolSchema>
export const connectorToolListSchema = z.array(connectorToolSchema)

/**
 * Create and update (PUT) take the same body; a PUT always sends the required
 * fields again. Both optional fields are replace-only: omitting keeps them, and
 * clearing a populated one is unverified (so `null` is not offered).
 */
export type CreateConnectorToolInput = {
  name: string
  description: string
  request_definition: RequestDefinition
  user_auth_required: boolean
  user_auth_action_config?: UserAuthActionConfig
  transformation_spec?: TransformationSpec
}
export type UpdateConnectorToolInput = CreateConnectorToolInput

/**
 * `output` is the upstream response, JSON-encoded as a string. The outer
 * `status` is `"success"` even when the upstream API failed: read `output`
 * through `parseToolRunOutput`.
 */
export const toolRunSchema = z.object({
  status: z.enum(["success", "error"]),
  output: z.string(),
})
export type ToolRun = z.infer<typeof toolRunSchema>

/** `code`: 1 = the tool ran (see the upstream status), 2 = external service error. */
const toolRunEnvelopeSchema = z.object({
  status: z.object({
    code: z.number(),
    message: nullishString,
    failure_code: z.number().nullish(),
  }),
  /** A JSON string for code 1, `""` for code 2. */
  body: z.string(),
})

/** `body` of a code-1 run: the upstream HTTP status and what it answered. */
const toolRunBodySchema = z.object({
  output: z.object({
    status: z.number(),
    data: z.unknown().optional(),
  }),
})

/** The real result of a tool run, read from the inner `output` envelope. */
export type ToolRunOutcome = {
  code: number
  message: string | null
  failureCode: number | null
  upstreamHttpStatus: number | null
  upstreamData: unknown
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return
  }
}

/**
 * Reads a run's `output`. `null` means it is not the envelope Meta documents
 * (the caller reports an unknown outcome, never a failure).
 */
export const parseToolRunOutput = (run: ToolRun): ToolRunOutcome | null => {
  const envelope = toolRunEnvelopeSchema.safeParse(parseJson(run.output))
  if (!envelope.success) {
    return null
  }
  const { status, body } = envelope.data
  const upstream = toolRunBodySchema.safeParse(parseJson(body))
  return {
    code: status.code,
    message: status.message ?? null,
    failureCode: status.failure_code ?? null,
    upstreamHttpStatus: upstream.success ? upstream.data.output.status : null,
    upstreamData: upstream.success ? upstream.data.output.data : undefined,
  }
}

export const allowlistEntrySchema = z.object({
  id: z.string(),
  consumer_phone_number: nullishString,
  consumer_bsuid: nullishString,
  consumer_instagram_username: nullishString,
})
export type AllowlistEntry = z.infer<typeof allowlistEntrySchema>
export const allowlistSchema = z.array(allowlistEntrySchema)

/** Exactly one identity; Meta rejects both together. */
export type AllowlistPhoneInput = {
  consumer_phone_number: string
  consumer_bsuid?: never
}
export type AllowlistBsuidInput = {
  consumer_bsuid: string
  consumer_phone_number?: never
}
export type AllowlistInput = AllowlistPhoneInput | AllowlistBsuidInput

const budgetUnitSchema = z.enum(["token", "ai_turn"])
const budgetWindowSchema = z.enum([
  "one_day",
  "seven_days",
  "fourteen_days",
  "thirty_days",
])

export const budgetSchema = z.object({
  budget_id: z.string(),
  unit_type: budgetUnitSchema,
  time_window: budgetWindowSchema,
  max_budget: z.number(),
  /** `YYYY-MM-DD`, absent for a plain rolling-window cap. */
  start_date: nullishString,
  end_date: nullishString,
})
export type Budget = z.infer<typeof budgetSchema>
export const budgetsResponseSchema = z.object({
  budgets: z.array(budgetSchema),
})
export type BudgetsResponse = z.infer<typeof budgetsResponseSchema>

/** A budget we send: leave `budget_id` out for a new one; dates out when absent, never `null`. */
export type BudgetInput = {
  budget_id?: string
  unit_type: z.infer<typeof budgetUnitSchema>
  time_window: z.infer<typeof budgetWindowSchema>
  /** An integer of at least 1. */
  max_budget: number
  start_date?: string
  end_date?: string
}

const conversationStepSchema = z.object({
  type: z.enum(["LLM_CALL", "TOOL_CALL"]),
  latency_ms: z.number().nullish(),
  status: z.enum(["SUCCESS", "ERROR", "TIMEOUT"]).nullish(),
  llm_output_preview: nullishString,
  tool_name: nullishString,
  tool_input: nullishString,
  tool_output: nullishString,
})
export type ConversationStep = z.infer<typeof conversationStepSchema>

/** Live: no `message_id`, and `timestamp` is milliseconds (`agent_test` uses seconds). */
const conversationTurnSchema = z.object({
  turn_id: z.string(),
  message_id: nullishString,
  e2e_latency_ms: z.number().nullish(),
  timestamp: z.number().nullish(),
  conversation_id: z.string(),
  steps: z.array(conversationStepSchema),
})
export type ConversationTurn = z.infer<typeof conversationTurnSchema>

export const conversationTurnsSchema = z.object({
  data: z.array(conversationTurnSchema),
  paging: z
    .object({
      cursors: z
        .object({ before: nullishString, after: nullishString })
        .nullish(),
      previous: nullishString,
      /** Absent on the last page; a short or empty page can still have one. */
      next: nullishString,
    })
    .nullish(),
})
export type ConversationTurns = z.infer<typeof conversationTurnsSchema>

export type ConversationTurnsQuery = {
  /** A phone number, a BSUID, or an `agent_test` `conversation_id`. */
  user_phone_number: string
  start_timestamp_ms?: number
  end_timestamp_ms?: number
  before?: string
  after?: string
  limit?: number
}

/** The statuses Meta documents; the field itself is a free string, so an unknown one still parses. */
export const WEBSITE_CRAWL_STATUSES = [
  "not_started",
  "pending",
  "in_progress",
  "completed",
  "completed_no_data",
  "failed",
] as const
export type WebsiteCrawlStatus = (typeof WEBSITE_CRAWL_STATUSES)[number]

export const websiteSchema = z.object({
  id: z.string(),
  url: z.string(),
  crawl_status: nullishString,
  crawl_error: nullishString,
  pages_crawled: z.number().nullish(),
  last_crawled_at: z.number().nullish(),
  created_at: z.number().nullish(),
  included_sub_domains: z.array(z.string()).nullish(),
  included_url_patterns: z.array(z.string()).nullish(),
  excluded_sub_domains: z.array(z.string()).nullish(),
  excluded_url_patterns: z.array(z.string()).nullish(),
  single_urls: z.array(z.string()).nullish(),
})
export type Website = z.infer<typeof websiteSchema>
export const websiteListSchema = z.array(websiteSchema)

/**
 * Create and update (PUT) take the same body. A PUT without `url` is a 400, and
 * saving restarts the crawl, so callers send every field.
 */
export type WebsiteInput = {
  url: string
  included_sub_domains?: string[]
  included_url_patterns?: string[]
  excluded_sub_domains?: string[]
  excluded_url_patterns?: string[]
  single_urls?: string[]
}

/** Meta shows no processing state for a file. */
export const knowledgeFileSchema = z.object({
  id: z.string(),
  file_name: z.string(),
})
export type KnowledgeFile = z.infer<typeof knowledgeFileSchema>
export const knowledgeFileListSchema = z.array(knowledgeFileSchema)
