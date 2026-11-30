import { z } from "zod"

const nullishString = z.string().nullish()

export const agentChannelSchema = z.enum([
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

export const aiAudienceSchema = z.enum(["ALLOWLISTED_ONLY", "EVERYONE"])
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
  followup?: z.input<typeof followupSettingsSchema>
  voice?: z.input<typeof voiceSettingsSchema>
  never_say_phrases?: string[]
}

export const configVersionSchema = z.object({
  version_id: z.string(),
  activated_at: z.number(),
  activated_by: nullishString,
  reason: nullishString,
  is_active: z.boolean(),
})
export type ConfigVersion = z.infer<typeof configVersionSchema>

export const testReplySchema = z.object({
  message_id: z.string(),
  agent_response: z.string(),
  conversation_id: z.string(),
  timestamp: z.number().nullish(),
  handoff_reason: nullishString,
  no_response_reason: nullishString,
  quick_replies: z.array(z.string()).nullish(),
  product_variant_ids: z.array(z.string()).nullish(),
  ui_components: z
    .array(
      z.looseObject({
        component_type: z.string(),
        source: z.enum(["ui_skill", "builtin"]),
        id: nullishString,
      }),
    )
    .nullish(),
})
export type TestReply = z.infer<typeof testReplySchema>

export const businessInfoContactSchema = z.object({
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

export const skillStatusSchema = z.enum(["active", "pending_review", "blocked"])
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

export const connectorAuthTypeSchema = z.enum([
  "OAUTH2",
  "OAUTH2_CLIENT_CREDENTIALS",
  "API_KEY",
  "BASIC",
  "CUSTOM",
  "NONE",
])
export type ConnectorAuthType = z.infer<typeof connectorAuthTypeSchema>

const apiKeyParamSchema = z.object({
  field_name: z.string(),
  value: z.string(),
  prefix: nullishString,
})
export type ApiKeyParam = z.infer<typeof apiKeyParamSchema>

export const apiKeyConfigSchema = z.object({
  headers: z.array(apiKeyParamSchema).nullish(),
  query_params: z.array(apiKeyParamSchema).nullish(),
  body_params: z.array(apiKeyParamSchema).nullish(),
})
export type ApiKeyConfig = z.infer<typeof apiKeyConfigSchema>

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
  // Secret values come back masked ("********").
  auth_config: z
    .object({
      api_key: apiKeyConfigSchema.nullish(),
      oauth2_client_credentials: z.looseObject({}).nullish(),
    })
    .nullish(),
  mcp_tool_sync: z.looseObject({}).nullish(),
  mtls_config: z.looseObject({}).nullish(),
  user_auth_injection_config: z.looseObject({}).nullish(),
})
export type Connector = z.infer<typeof connectorSchema>
export const connectorListSchema = z.array(connectorSchema)

export type CreateConnectorInput = {
  name: string
  description: string
  base_url: string
  auth_type: "API_KEY" | "NONE"
  connector_protocol?: "HTTP"
  auth_config?: { api_key: ApiKeyConfig }
}

const parameterNodeSchema = z.object({
  type: z.enum(["string", "integer", "number", "boolean"]),
  description: nullishString,
  required: z.boolean().nullish(),
  binding: z.looseObject({}).nullish(),
})
export type ParameterNode = z.input<typeof parameterNodeSchema>

export const requestDefinitionSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]),
  path: z.string(),
  path_parameters: z.record(z.string(), parameterNodeSchema).nullish(),
  query_parameters: z.record(z.string(), parameterNodeSchema).nullish(),
  headers: z.record(z.string(), parameterNodeSchema).nullish(),
  body: z.looseObject({}).nullish(),
})
export type RequestDefinition = z.input<typeof requestDefinitionSchema>

export const connectorToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  request_definition: requestDefinitionSchema,
  user_auth_required: z.boolean(),
  user_auth_action_config: z.looseObject({}).nullish(),
  transformation_spec: z.looseObject({}).nullish(),
})
export type ConnectorTool = z.infer<typeof connectorToolSchema>
export const connectorToolListSchema = z.array(connectorToolSchema)

export type CreateConnectorToolInput = {
  name: string
  description: string
  request_definition: RequestDefinition
  user_auth_required: boolean
}

/** `output` is the upstream response, JSON-encoded as a string. */
export const toolRunSchema = z.object({
  status: z.enum(["success", "error"]),
  output: z.string(),
})
export type ToolRun = z.infer<typeof toolRunSchema>
