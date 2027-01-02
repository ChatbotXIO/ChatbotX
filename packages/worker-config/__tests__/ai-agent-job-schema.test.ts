import { describe, expect, test, vi } from "vitest"
import {
  AIJobAction,
  aiAgentQueue,
  aiJobDataSchema,
  enqueueConversationIntelligence,
  enqueueIntelligenceSourceReview,
} from "../src/queues/ai-agent"

const automatedResponseJob = {
  type: AIJobAction.processAutomatedResponse,
  data: {
    conversationId: "conversation-1",
    contactInboxId: "contact-inbox-1",
    messageId: "message-1",
  },
}

const commentAIReplyJob = {
  type: AIJobAction.commentAIReply,
  data: {
    automationId: "automation-1",
    integrationType: "messenger",
    integrationIdentifier: "page-1",
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    contactInboxId: "contact-inbox-1",
    commentId: "comment-1",
    agentId: "agent-1",
    replyChannel: "public",
    channelType: "messenger",
    message: "hello",
  },
}

const storyReplyJob = {
  type: AIJobAction.processStoryReplyAutomation,
  data: {
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    contactInboxId: "contact-inbox-1",
    messageId: "message-1",
    storyId: "story-1",
    channelType: "instagram",
  },
}

const storyMentionJob = {
  type: AIJobAction.processStoryMentionAutomation,
  data: {
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    contactInboxId: "contact-inbox-1",
    messageId: "message-1",
    channelType: "instagramFacebook",
  },
}

describe("aiJobDataSchema Phase 1 reply jobs", () => {
  test.each([
    automatedResponseJob,
    commentAIReplyJob,
    storyReplyJob,
    storyMentionJob,
  ])("parses $type payloads", (jobData) => {
    expect(aiJobDataSchema.parse(jobData)).toEqual(jobData)
  })

  test("rejects model-shaped identifiers at the Redis boundary", () => {
    expect(
      aiJobDataSchema.safeParse({
        ...automatedResponseJob,
        data: {
          ...automatedResponseJob.data,
          conversationId: { id: "conversation-1" },
        },
      }).success,
    ).toBe(false)
  })

  test("rejects a new comment AI reply without automationId", () => {
    const { automationId: _automationId, ...legacyData } =
      commentAIReplyJob.data

    expect(
      aiJobDataSchema.safeParse({
        type: AIJobAction.commentAIReply,
        data: legacyData,
      }).success,
    ).toBe(false)
  })

  test("rejects malformed story reply channels", () => {
    expect(
      aiJobDataSchema.safeParse({
        ...storyReplyJob,
        data: { ...storyReplyJob.data, channelType: "messenger" },
      }).success,
    ).toBe(false)
  })
})

test("analysis and source review deduplicate independently and keep only the latest active successor", async () => {
  const add = vi
    .spyOn(aiAgentQueue, "add")
    .mockResolvedValue({} as Awaited<ReturnType<typeof aiAgentQueue.add>>)
  const now = vi.spyOn(Date, "now").mockReturnValue(1000)
  try {
    const scope = { workspaceId: "1", conversationId: "2" }
    const job = {
      ...scope,
      episodeId: "2",
      settingsVersion: 1,
      sourceRevision: 1,
      dueAt: new Date(481_000).toISOString(),
    }
    await enqueueConversationIntelligence(job)
    await enqueueIntelligenceSourceReview(scope)
    for (const [action, payload, opts] of add.mock.calls) {
      expect(aiJobDataSchema.safeParse(payload).success).toBe(true)
      expect(opts?.deduplication).toEqual({
        id: `${action}:1:2`,
        replace: true,
        keepLastIfActive: true,
      })
      expect(opts?.priority).toBe(4)
      expect(opts?.jobId).toBeUndefined()
    }
    expect(add.mock.calls[0]?.[2]?.delay).toBe(480_000)
    expect(add.mock.calls[1]?.[1]).toEqual({
      type: AIJobAction.reconcileIntelligenceSources,
      data: scope,
    })
  } finally {
    add.mockRestore()
    now.mockRestore()
  }
})
