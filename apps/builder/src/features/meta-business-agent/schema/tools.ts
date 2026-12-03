import type { ToolBodyNode } from "@chatbotx.io/business"
import {
  TOOL_CONVERSATION_FIELDS,
  TOOL_METHODS,
  TOOL_SCALAR_TYPES,
  TOOL_TEST_OUTCOMES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { z } from "zod"
import { hasChange, RESOURCE_ID_PATTERN } from "./knowledge"

const MAX_NAME_LENGTH = 64
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_PATH_LENGTH = 2048
const MAX_VALUE_LENGTH = 4096
const MAX_PARAMETERS = 50

export const toolIdShape = {
  toolId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe("Tool id. Get it from metaBusinessAgent.listTools (tools[].id)."),
}

// ---------------------------------------------------------- Parameter source

const agentSourceSchema = z.object({
  source: z.literal("agent").describe("The agent decides the value."),
})
const fixedSourceSchema = z.object({
  source: z.literal("fixed").describe("The tool always sends this value."),
  value: z
    .string()
    .max(MAX_VALUE_LENGTH)
    .describe("Written as text; it must read as the parameter's type."),
})
const conversationSourceSchema = z.object({
  source: z
    .literal("conversation")
    .describe("Meta fills the value in from the chat."),
  field: z
    .enum(TOOL_CONVERSATION_FIELDS)
    .describe(
      "What Meta supplies, for example `customerPhone`. In a test run the chat does not exist: send a sample.",
    ),
})
const parameterSourceSchema = z.discriminatedUnion("source", [
  agentSourceSchema,
  fixedSourceSchema,
  conversationSourceSchema,
])

const descriptionField = z
  .string()
  .max(MAX_DESCRIPTION_LENGTH)
  .nullable()
  .default(null)
  .describe("Tells the agent what the value is. Omit it for none.")

const scalarParameterSchema = z.object({
  type: z.enum(TOOL_SCALAR_TYPES),
  description: descriptionField,
  required: z
    .boolean()
    .default(false)
    .describe("A path parameter is always required."),
  source: parameterSourceSchema.default({ source: "agent" }),
})

const parameterRecord = z
  .record(z.string().min(1).max(MAX_NAME_LENGTH), scalarParameterSchema)
  .refine((value) => Object.keys(value).length <= MAX_PARAMETERS, {
    message: `At most ${MAX_PARAMETERS} parameters.`,
  })

// ---------------------------------------------------------------- Body nodes

const toolScalarNodeSchema = z.object({
  type: z.enum(TOOL_SCALAR_TYPES),
  description: descriptionField,
  source: parameterSourceSchema.default({ source: "agent" }),
})

const toolObjectNodeSchema = z.object({
  type: z.literal("object"),
  description: descriptionField,
  get properties(): z.ZodType<Record<string, ToolBodyNode>> {
    return z.record(z.string().min(1).max(MAX_NAME_LENGTH), toolBodyNodeSchema)
  },
  required: z
    .array(z.string())
    .default([])
    .describe("Property names the agent must always fill in."),
})

const toolArrayNodeSchema = z.object({
  type: z.literal("array"),
  description: descriptionField,
  get items(): z.ZodType<ToolBodyNode> {
    return toolBodyNodeSchema
  },
})

/** A body field: a scalar carries its source; an object or array never does. */
const toolBodyNodeSchema: z.ZodType<ToolBodyNode> = z.discriminatedUnion(
  "type",
  [toolScalarNodeSchema, toolObjectNodeSchema, toolArrayNodeSchema],
)

const toolBodySchema = z.object({
  params: z.record(z.string().min(1).max(MAX_NAME_LENGTH), toolBodyNodeSchema),
  required: z.array(z.string()).default([]),
})

const toolRequestSchema = z
  .object({
    method: z.enum(TOOL_METHODS),
    path: z
      .string()
      .min(1)
      .max(MAX_PATH_LENGTH)
      .describe(
        "Starts with `/`. A `{name}` placeholder needs a path parameter of that name.",
      ),
    pathParameters: parameterRecord.default({}),
    queryParameters: parameterRecord.default({}),
    headers: parameterRecord.default({}),
    body: toolBodySchema
      .nullable()
      .default(null)
      .describe("A JSON body. `null` for none."),
  })
  .describe("The HTTP call the tool makes against the connection's base URL.")

/** A tool as Meta returns it: an MCP connection's discovered tool has an empty path. */
const toolRequestResource = toolRequestSchema.extend({
  path: z
    .string()
    .max(MAX_PATH_LENGTH)
    .describe(
      "Starts with `/`; empty for a tool an MCP connection discovered (those are read-only).",
    ),
})

// ------------------------------------------------------------ Advanced fields

const transformationSpecSchema = z
  .object({
    version: z.number(),
    steps: z.array(
      z.object({
        kind: z.string(),
        target: z.string().nullish(),
        params: z.string().nullish(),
      }),
    ),
  })
  .describe(
    "Meta's response transformation, in Meta's own format. Replace-only: it cannot be cleared.",
  )

const userAuthActionSchema = z
  .object({
    user_action_tool_type: z.enum(["auth", "refresh"]),
    user_auth_token_path: z.string(),
    refresh_token_path: z.string().nullish(),
    expires_at_path: z.string().nullish(),
    expires_at_type: z.enum(["absolute", "relative_seconds"]).nullish(),
  })
  .describe(
    "Meta's sign-in action of a tool, in Meta's own format. Replace-only: it cannot be cleared.",
  )

// --------------------------------------------------------------------- Input

export const createToolShape = {
  name: z
    .string()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .describe("The tool's name. The agent sees it."),
  description: z
    .string()
    .min(1)
    .max(MAX_DESCRIPTION_LENGTH)
    .describe("When and how the agent should use the tool."),
  request: toolRequestSchema,
  requiresUserAuth: z
    .boolean()
    .describe(
      "True when the customer must sign in before the agent may call it.",
    ),
  transformationSpec: transformationSpecSchema.optional(),
  userAuthAction: userAuthActionSchema.optional(),
}

export const updateToolShape = {
  name: createToolShape.name.optional(),
  description: createToolShape.description.optional(),
  request: toolRequestSchema.optional(),
  requiresUserAuth: createToolShape.requiresUserAuth.optional(),
  transformationSpec: transformationSpecSchema.optional(),
  userAuthAction: userAuthActionSchema.optional(),
}

export const hasToolChange = hasChange(
  Object.keys(updateToolShape) as (keyof typeof updateToolShape)[],
)

export const runToolTestShape = {
  input: z
    .record(z.string(), z.unknown())
    .describe(
      "One value per parameter name. Fixed parameters are filled in; a value bound to the conversation needs a sample here.",
    ),
}

// ------------------------------------------------------------------ Resources

export const toolResource = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  request: toolRequestResource,
  requiresUserAuth: z.boolean(),
  transformationSpec: transformationSpecSchema.nullable(),
  userAuthAction: userAuthActionSchema.nullable(),
})

export const listToolsResponse = z.object({ tools: z.array(toolResource) })

export const toolTestResultResource = z.object({
  outcome: z
    .enum(TOOL_TEST_OUTCOMES)
    .describe(
      "`succeeded`: the service answered 2xx. `failed`: it answered otherwise or Meta could not call it. `unknown`: no answer arrived and the run is NOT retried (it may have happened).",
    ),
  upstreamHttpStatus: z.number().int().nullable(),
  failureMessage: z.string().nullable(),
  failureCode: z.number().int().nullable(),
  body: z
    .string()
    .nullable()
    .describe("The service's answer as text, cut at 64 KB."),
  truncated: z.boolean(),
})
