import { describe, expect, test } from "vitest"
import { refineStepsByChannel } from "../src/channel-rules/channel-step-refinement"
import {
  CHANNEL_FLOW_POLICIES,
  stepSupport,
} from "../src/channel-rules/policies"
import { getQuickReplyCountLimit } from "../src/channel-rules/policies/define"
import {
  type SendMessageNodeSchema,
  sendMessageNodeDefaultFn,
} from "../src/nodes/send-message"
import { buttonStepDefaultFn } from "../src/steps/button"
import { chooseChannelStepDefaultFn } from "../src/steps/choose-channel"
import { sendTextStepDefaultFn } from "../src/steps/send-text"

const QUICK_REPLY_LIMIT_MESSAGE = /at most 9 quick replies/

const collectIssues = (node: SendMessageNodeSchema) => {
  const issues: { message: string; path: PropertyKey[] }[] = []
  refineStepsByChannel([node], {
    addIssue: (issue: { message: string; path: PropertyKey[] }) =>
      issues.push(issue),
  } as never)
  return issues
}

const nodeWithQuickReplies = (channel: "voice" | "messenger", count: number) =>
  sendMessageNodeDefaultFn({
    nodeProps: {},
    detailProps: {
      beforeStep: chooseChannelStepDefaultFn({ channel }),
      quickReplies: Array.from({ length: count }, () =>
        buttonStepDefaultFn({ label: "Option" }),
      ),
      steps: [sendTextStepDefaultFn({ text: "Choose one" })],
    },
  })

describe("voice flow policy", () => {
  test("voice supports sendText without buttons and rejects sendImage", () => {
    expect(CHANNEL_FLOW_POLICIES.voice.steps.sendText).toBe(
      stepSupport.noButtons,
    )
    expect(CHANNEL_FLOW_POLICIES.voice.steps.sendImage).toBe(
      stepSupport.unsupported,
    )
  })

  test("getQuickReplyCountLimit reads the policy, else the schema ceiling", () => {
    expect(getQuickReplyCountLimit(CHANNEL_FLOW_POLICIES.voice)).toBe(9)
    expect(getQuickReplyCountLimit(CHANNEL_FLOW_POLICIES.messenger)).toBe(10)
  })

  test("publish rejects a voice sendMessage node with 10 quick replies", () => {
    expect(collectIssues(nodeWithQuickReplies("voice", 10))).toContainEqual(
      expect.objectContaining({
        message: expect.stringMatching(QUICK_REPLY_LIMIT_MESSAGE),
      }),
    )
  })

  test("publish accepts 9 quick replies on voice and 10 on messenger", () => {
    expect(collectIssues(nodeWithQuickReplies("voice", 9))).toEqual([])
    expect(collectIssues(nodeWithQuickReplies("messenger", 10))).toEqual([])
  })
})
