import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

import { zodFieldReference } from "../field-reference"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { stepTypes } from "./step-action"

export const aiExtractDataModels = {
  openai: {
    models: [
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5-pro",
      "gpt-5.5",
      "gpt-5.4-pro",
      "gpt-5.4",
      "gpt-5.4-mini",
      "gpt-5.4-nano",
      "gpt-5.2",
      "gpt-5.1",
      "gpt-4.1-mini",
      "gpt-4.1",
      "gpt-4o-mini",
      "gpt-4o",
    ],
    default: "gpt-5.4-mini",
  },
  gemini: {
    models: [
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.1-flash-lite",
      "gemini-3.1-pro-preview",
    ],
    default: "gemini-3.5-flash",
  },
  claude: {
    models: [
      "claude-fable-5-1",
      "claude-opus-5-5",
      "claude-sonnet-5",
      "claude-fable-5",
      "claude-opus-4-8",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-sonnet-4-5-20250929",
      "claude-haiku-4-5-20251001",
    ],
    default: "claude-haiku-4-5-20251001",
  },
  openrouter: {
    models: [
      "openai/gpt-6-astra",
      "openai/gpt-6-sol",
      "openai/gpt-6-luna",
      "openai/gpt-5.5-pro",
      "openai/gpt-5.5",
      "openai/gpt-5.4-pro",
      "openai/gpt-5.4",
      "openai/gpt-5.4-mini",
      "openai/gpt-5.2-pro",
      "openai/gpt-5.2",
      "openai/gpt-5.1",
      "openai/gpt-4.1",
      "openai/gpt-4o",
      "openai/gpt-4o-mini",
      "anthropic/claude-fable-5",
      "anthropic/claude-fable-5.1",
      "anthropic/claude-opus-5.5",
      "anthropic/claude-sonnet-5",
      "anthropic/claude-opus-4.8",
      "anthropic/claude-opus-4.6",
      "anthropic/claude-sonnet-4.6",
      "anthropic/claude-sonnet-4.5",
      "anthropic/claude-haiku-4.5",
      "google/gemini-3.5-flash",
      "google/gemini-3.8-flash",
      "google/gemini-3.7-flash",
      "google/gemini-3.6-flash",
      "google/gemini-3.5-flash-lite",
      "google/gemini-3.1-pro-preview",
      "google/gemini-3.1-flash-lite",
      "google/gemini-2.5-flash",
      "google/gemini-2.5-flash-lite",
      "google/gemini-2.5-pro",
    ],
    default: "openai/gpt-5.4-mini",
  },
  muse: {
    models: ["muse-spark-1.3", "muse-spark-1.2", "muse-wonder-1.0"],
    default: "muse-spark-1.3",
  },
} as const

const extractFieldSchema = z.object({
  key: z.string().trim().min(1),
  customFieldId: zodFieldReference(),
  description: z.string().trim().optional(),
})

const extractDataBase = {
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.aiExtractData)
    .describe('Step type discriminator: "aiExtractData".'),
  extractFields: z.array(extractFieldSchema),
  states: z.tuple([successStateSchema, errorStateSchema]).optional(),
}

export const aiExtractDataNativeProviderSchema = z.enum([
  "openai",
  "gemini",
  "claude",
  "openrouter",
  "muse",
])
export type AIExtractDataNativeProvider = z.infer<
  typeof aiExtractDataNativeProviderSchema
>

export const aiExtractDataProviderSchema = z.enum([
  ...aiExtractDataNativeProviderSchema.options,
  "openaiCompatible",
  "aiPlatform",
])

const extractDataWithProviderBase = {
  ...extractDataBase,
  provider: aiExtractDataProviderSchema,
  integrationId: z.string().trim().optional(),
  model: z.string().trim(),
}

export const aiExtractDataSchema = z
  .discriminatedUnion("inputType", [
    z.object({
      ...extractDataWithProviderBase,
      inputType: z.literal("text"),
      inputFieldId: z.string().trim().min(1),
      file: z
        .object({
          attribute: z.string(),
          value: z.string(),
        })
        .optional(),
    }),
    z.object({
      ...extractDataWithProviderBase,
      inputType: z.literal("image"),
      inputFieldId: z.string().trim().min(1),
    }),
    z.object({
      ...extractDataWithProviderBase,
      inputType: z.literal("file"),
      inputFieldId: z.string().trim().min(1),
    }),
  ])
  .superRefine((value, ctx) => {
    // AI Platform: an empty model means the tenant's default model.
    if (value.provider !== "aiPlatform" && !value.model.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "Model is required",
      })
    }
    if (value.provider === "openaiCompatible" && !value.integrationId?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["integrationId"],
        message: "Integration is required",
      })
    }
  })

export type AIExtractDataSchema = z.infer<typeof aiExtractDataSchema>

export const aiExtractDataDefaultFn = (
  props: Partial<AIExtractDataSchema> = {},
): AIExtractDataSchema => {
  const provider = props.provider ?? "openai"
  const model =
    props.model ??
    (provider === "openaiCompatible" || provider === "aiPlatform"
      ? ""
      : aiExtractDataModels[provider].default)

  return {
    id: createId(),
    inputType: "text",
    inputFieldId: "",
    provider,
    ...(provider === "openaiCompatible"
      ? { integrationId: "integrationId" in props ? props.integrationId : "" }
      : {}),
    model,
    extractFields: [],
    ...props,
    stepType: stepTypes.enum.aiExtractData,
    states: [successStateDefaultFn(), errorStateDefaultFn()],
  }
}
