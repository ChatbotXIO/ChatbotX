import {
  AISpeechToTextDefaultFn,
  AITextToSpeechDefaultFn,
  aiEditImageDefaultFn,
  aiGenerateImageDefaultFn,
  aiSegmentImageDefaultFn,
} from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import {
  getHeavyJobCompletionWaitTimeoutMs,
  getHeavyJobOptions,
  HeavyJobAction,
  heavyAnalyzeImageResultSchema,
  heavyExtractTextFromFileResultSchema,
  heavyJobDataSchema,
  heavyStepResultSchema,
} from "../src/queues/heavy"

const stepBaseData = {
  conversationId: "conversation-1",
  contactInboxId: "contact-inbox-1",
}

describe("heavyJobDataSchema", () => {
  test.each([
    {
      type: HeavyJobAction.processAIFile,
      data: { aiFileId: "ai-file-1" },
    },
    {
      type: HeavyJobAction.processAIFile,
      data: { aiFileId: "ai-file-1", runId: "run-1" },
    },
    {
      type: HeavyJobAction.aiEditImage,
      data: {
        ...stepBaseData,
        step: aiEditImageDefaultFn({
          id: "1",
          inputFieldId: "custom-field-input",
          prompt: "Make it brighter",
          outputFieldId: "custom-field-output",
        }),
      },
    },
    {
      type: HeavyJobAction.aiSegmentImage,
      data: {
        ...stepBaseData,
        step: aiSegmentImageDefaultFn({
          id: "5",
          inputFieldId: "custom-field-input",
          target: "product box",
          outputFieldId: "custom-field-output",
          detailsOutputFieldId: "custom-field-details",
        }),
      },
    },
    {
      type: HeavyJobAction.aiGenerateImage,
      data: {
        ...stepBaseData,
        step: aiGenerateImageDefaultFn({
          id: "2",
          prompt: "A quiet workspace",
          outputFieldId: "custom-field-output",
        }),
      },
    },
    {
      type: HeavyJobAction.aiSpeechToText,
      data: {
        ...stepBaseData,
        step: AISpeechToTextDefaultFn({
          id: "3",
          inputFieldId: "custom-field-audio",
          outputFieldId: "custom-field-output",
        }),
      },
    },
    {
      type: HeavyJobAction.aiTextToSpeech,
      data: {
        ...stepBaseData,
        step: AITextToSpeechDefaultFn({
          id: "4",
          message: "Xin chao",
          outputFieldId: "custom-field-output",
        }),
      },
    },
    {
      type: HeavyJobAction.extractTextFromFile,
      data: {
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        attachmentId: "attachment-1",
        originPath: "workspace-1/files/manual.pdf",
        mimeType: "application/pdf",
        query: "refund policy",
      },
    },
    {
      type: HeavyJobAction.analyzeImage,
      data: {
        workspaceId: "workspace-1",
        originPath: "workspace-1/images/photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
        prompt: "Describe this image",
        providerInfo: { provider: "openai", model: "gpt-4o-mini" },
      },
    },
  ])("parses $type payloads", (jobData) => {
    expect(heavyJobDataSchema.parse(jobData)).toEqual(jobData)
  })

  test("rejects model-shaped identifiers at the Redis boundary", () => {
    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.aiGenerateImage,
        data: {
          conversationId: { id: "conversation-1" },
          contactInboxId: "contact-inbox-1",
          step: aiGenerateImageDefaultFn({
            prompt: "A quiet workspace",
            outputFieldId: "custom-field-output",
          }),
        },
      }).success,
    ).toBe(false)
  })

  test("accepts a durable continuation for a flow-owned heavy step", () => {
    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.aiGenerateImage,
        data: {
          ...stepBaseData,
          outcomeKey: "heavy-step-outcome-1",
          continuation: {
            flowExecutionKey: "flow-execution-1",
            flowId: "flow-1",
            flowVersionId: "flow-version-1",
            nodeId: "node-1",
          },
          step: aiGenerateImageDefaultFn({
            id: "2",
            prompt: "A quiet workspace",
            outputFieldId: "custom-field-output",
          }),
        },
      }).success,
    ).toBe(true)
  })

  test("keeps the inbox sender on a durable continuation instead of stripping it", () => {
    const parsed = heavyJobDataSchema.parse({
      type: HeavyJobAction.aiGenerateImage,
      data: {
        ...stepBaseData,
        outcomeKey: "heavy-step-outcome-1",
        continuation: {
          flowExecutionKey: "flow-execution-1",
          flowId: "flow-1",
          sendFrom: "inbox",
          sentByUserId: "user-1",
        },
        step: aiGenerateImageDefaultFn({
          id: "2",
          prompt: "A quiet workspace",
          outputFieldId: "custom-field-output",
        }),
      },
    })

    expect(
      "continuation" in parsed.data ? parsed.data.continuation : undefined,
    ).toMatchObject({ sendFrom: "inbox", sentByUserId: "user-1" })
  })

  test("keeps every comment anchor field on a durable continuation, and accepts one queued without the comment conversation", () => {
    const parseAnchor = (commentAnchor: Record<string, unknown>) => {
      const parsed = heavyJobDataSchema.parse({
        type: HeavyJobAction.aiGenerateImage,
        data: {
          ...stepBaseData,
          outcomeKey: "heavy-step-outcome-1",
          continuation: {
            flowExecutionKey: "flow-execution-1",
            flowId: "flow-1",
            commentAnchor,
          },
          step: aiGenerateImageDefaultFn({
            id: "2",
            prompt: "A quiet workspace",
            outputFieldId: "custom-field-output",
          }),
        },
      })
      return "continuation" in parsed.data
        ? parsed.data.continuation?.commentAnchor
        : undefined
    }

    const full = {
      commentId: "comment-1",
      replyChannel: "private",
      automationId: "automation-1",
      sourceCommentConversationId: "conversation-1",
      channelPostId: "post-1",
      spent: true,
    }
    expect(parseAnchor(full)).toEqual(full)
    expect(
      parseAnchor({ commentId: "comment-1", replyChannel: "private" }),
    ).toEqual({ commentId: "comment-1", replyChannel: "private" })
  })

  test("validates full openai-compatible provider config for image analysis", () => {
    expect(
      heavyJobDataSchema.parse({
        type: HeavyJobAction.analyzeImage,
        data: {
          workspaceId: "workspace-1",
          originPath: "workspace-1/images/photo.png",
          mimeType: "image/png",
          sizeBytes: 1024,
          prompt: "Describe this image",
          providerInfo: {
            kind: "openaiCompatible",
            integrationId: "integration-1",
            model: "custom-model",
          },
        },
      }),
    ).toEqual({
      type: HeavyJobAction.analyzeImage,
      data: {
        workspaceId: "workspace-1",
        originPath: "workspace-1/images/photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
        prompt: "Describe this image",
        providerInfo: {
          kind: "openaiCompatible",
          integrationId: "integration-1",
          model: "custom-model",
        },
      },
    })

    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.analyzeImage,
        data: {
          workspaceId: "workspace-1",
          originPath: "workspace-1/images/photo.png",
          mimeType: "image/png",
          sizeBytes: 1024,
          prompt: "Describe this image",
          providerInfo: { provider: "openai", modelId: "gpt-4o-mini" },
        },
      }).success,
    ).toBe(false)
  })
})

describe("heavy result schemas", () => {
  test("requires at least one output value for successful flow-step results", () => {
    const outputValues = [
      {
        customFieldId: "custom-field-output",
        value: "https://cdn.example.com/result.png",
      },
      { customFieldId: "custom-field-details", value: '{"count":1}' },
    ]

    expect(
      heavyStepResultSchema.parse({ status: "success", outputValues }),
    ).toEqual({ status: "success", outputValues })

    expect(heavyStepResultSchema.safeParse({ status: "success" }).success).toBe(
      false,
    )
    expect(
      heavyStepResultSchema.safeParse({ status: "success", outputValues: [] })
        .success,
    ).toBe(false)
    expect(
      heavyStepResultSchema.safeParse({
        status: "success",
        outputValues: [{ customFieldId: "custom-field-output", value: "" }],
      }).success,
    ).toBe(false)
  })

  test("rejects the legacy single outputValue success shape", () => {
    expect(
      heavyStepResultSchema.safeParse({
        status: "success",
        outputValue: "https://cdn.example.com/result.png",
      }).success,
    ).toBe(false)
  })

  test("accepts a skip result without output values", () => {
    expect(heavyStepResultSchema.parse({ status: "skip" })).toEqual({
      status: "skip",
    })
  })

  test("requires errorMessage for failed flow-step results", () => {
    expect(
      heavyStepResultSchema.parse({
        status: "error",
        errorMessage: "Provider failed",
      }),
    ).toEqual({
      status: "error",
      errorMessage: "Provider failed",
    })

    expect(heavyStepResultSchema.safeParse({ status: "error" }).success).toBe(
      false,
    )
  })

  test("keeps tool results bounded and separate from flow-step results", () => {
    expect(
      heavyExtractTextFromFileResultSchema.parse({
        snippets: ["Matched paragraph"],
        truncated: true,
      }),
    ).toEqual({ snippets: ["Matched paragraph"], truncated: true })

    expect(
      heavyAnalyzeImageResultSchema.parse({ analysis: "A product photo" }),
    ).toEqual({ analysis: "A product photo" })
  })
})

describe("heavy job policies", () => {
  test("uses longer retry budget for AI file processing", () => {
    expect(getHeavyJobOptions(HeavyJobAction.processAIFile)).toEqual(
      expect.objectContaining({
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
      }),
    )
  })

  test.each([
    HeavyJobAction.aiGenerateImage,
    HeavyJobAction.aiEditImage,
    HeavyJobAction.aiSegmentImage,
  ])("keeps paid media retries bounded with a longer backoff for %s", (action) => {
    expect(getHeavyJobOptions(action)).toEqual(
      expect.objectContaining({
        attempts: 2,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 500 },
      }),
    )
  })
})

describe("aiSegmentImage heavy contract", () => {
  const segmentStep = (overrides = {}) =>
    aiSegmentImageDefaultFn({
      id: "5",
      inputFieldId: "custom-field-input",
      target: "product box",
      outputFieldId: "custom-field-output",
      ...overrides,
    })

  test("rejects a step whose details share the output field at the Redis boundary", () => {
    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.aiSegmentImage,
        data: {
          ...stepBaseData,
          step: segmentStep({ detailsOutputFieldId: "custom-field-output" }),
        },
      }).success,
    ).toBe(false)
  })

  test("rejects a segment job carrying another step type", () => {
    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.aiSegmentImage,
        data: {
          ...stepBaseData,
          step: aiGenerateImageDefaultFn({
            id: "2",
            prompt: "A quiet workspace",
            outputFieldId: "custom-field-output",
          }),
        },
      }).success,
    ).toBe(false)
  })

  test("rejects a segment job without its conversation", () => {
    expect(
      heavyJobDataSchema.safeParse({
        type: HeavyJobAction.aiSegmentImage,
        data: { contactInboxId: "contact-inbox-1", step: segmentStep() },
      }).success,
    ).toBe(false)
  })

  test("keeps the durable continuation on a segment job", () => {
    const parsed = heavyJobDataSchema.parse({
      type: HeavyJobAction.aiSegmentImage,
      data: {
        ...stepBaseData,
        outcomeKey: "heavy-step-outcome-1",
        continuation: {
          flowExecutionKey: "flow-execution-1",
          flowId: "flow-1",
        },
        step: segmentStep(),
      },
    })

    expect(parsed.data).toMatchObject({
      outcomeKey: "heavy-step-outcome-1",
      continuation: { flowExecutionKey: "flow-execution-1" },
    })
  })

  test("waits for both paid attempts, the backoff and the handoff", () => {
    // 2 × 120s + 30s backoff + 60s QueueEvents handoff.
    expect(
      getHeavyJobCompletionWaitTimeoutMs(
        HeavyJobAction.aiSegmentImage,
        120_000,
      ),
    ).toBe(330_000)
  })

  test("strips stray fields from a skip result", () => {
    expect(
      heavyStepResultSchema.parse({
        status: "skip",
        outputValues: [{ customFieldId: "x", value: "y" }],
      }),
    ).toEqual({ status: "skip" })
  })

  test("rejects an output value without its custom field", () => {
    expect(
      heavyStepResultSchema.safeParse({
        status: "success",
        outputValues: [{ customFieldId: "", value: "https://cdn/x.png" }],
      }).success,
    ).toBe(false)
  })
})
