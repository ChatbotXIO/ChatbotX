import { channelTypes } from "@chatbotx.io/utils/channel"
import { describe, expect, test } from "vitest"
import { flowSpecSchema } from "../src/authoring/spec-schema"
import { refineStepsByChannel } from "../src/channel-rules/channel-step-refinement"
import { CHANNEL_FLOW_POLICIES } from "../src/channel-rules/policies"
import {
  type SendMessageNodeSchema,
  sendMessageNodeDefaultFn,
} from "../src/nodes/send-message"
import {
  BUTTON_LABEL_MAX,
  buttonStepDefaultFn,
  buttonStepSchema,
  COMMON_BUTTON_LABEL_MAX,
} from "../src/steps/button"
import { chooseChannelStepDefaultFn } from "../src/steps/choose-channel"
import { sendCardStepDefaultFn } from "../src/steps/send-card"
import { sendCarouselStepDefaultFn } from "../src/steps/send-carousel"
import { sendTextStepDefaultFn } from "../src/steps/send-text"

const label = (length: number) => "a".repeat(length)

const node = (
  channel: string,
  steps: SendMessageNodeSchema["data"]["details"]["steps"],
  quickReplies: SendMessageNodeSchema["data"]["details"]["quickReplies"] = [],
) =>
  sendMessageNodeDefaultFn({
    nodeProps: {},
    detailProps: {
      beforeStep: chooseChannelStepDefaultFn({ channel }),
      quickReplies,
      steps,
    },
  })

const textWithLabel = (length: number) =>
  sendTextStepDefaultFn({
    text: "Hi",
    buttons: [buttonStepDefaultFn({ label: label(length) })],
  })

type Issue = {
  message: string
  path: PropertyKey[]
  params?: { capability?: Record<string, unknown> }
}

const collectIssues = (value: SendMessageNodeSchema) => {
  const issues: Issue[] = []
  refineStepsByChannel([value], {
    addIssue: (issue: Issue) => issues.push(issue),
  } as never)
  return issues
}

/** Every channel keeps 20 except Telegram, which takes 64. */
const EXPECTED_LABEL_LIMITS = Object.fromEntries(
  channelTypes.options.map((channel) => [
    channel,
    channel === channelTypes.enum.telegram ? 64 : 20,
  ]),
)

describe("button label limits", () => {
  test("BUTTON_LABEL_MAX is exactly the largest label limit of any channel policy", () => {
    const largest = Math.max(
      ...Object.values(CHANNEL_FLOW_POLICIES).map(
        (policy) => policy.limits.buttonLabel,
      ),
    )
    expect(
      BUTTON_LABEL_MAX,
      "A channel policy's limits.buttonLabel and BUTTON_LABEL_MAX (steps/button-limits.ts) disagree: the button schema caps labels at BUTTON_LABEL_MAX, so raise (or lower) it to the largest buttonLabel.",
    ).toBe(largest)
  })

  test("Telegram takes 64 characters, every other channel 20", () => {
    for (const channel of channelTypes.options) {
      expect(CHANNEL_FLOW_POLICIES[channel].limits.buttonLabel).toBe(
        EXPECTED_LABEL_LIMITS[channel],
      )
    }
    expect(COMMON_BUTTON_LABEL_MAX).toBe(20)
  })

  test("the button schema allows BUTTON_LABEL_MAX characters, not more", () => {
    expect(
      buttonStepSchema.safeParse(
        buttonStepDefaultFn({ label: label(BUTTON_LABEL_MAX) }),
      ).success,
    ).toBe(true)
    expect(
      buttonStepSchema.safeParse(
        buttonStepDefaultFn({ label: label(BUTTON_LABEL_MAX + 1) }),
      ).success,
    ).toBe(false)
  })

  test("publish takes a 64-character label on Telegram", () => {
    expect(collectIssues(node("telegram", [textWithLabel(64)]))).toEqual([])
  })

  test.each([
    "messenger",
    "whatsapp",
    "instagram",
    "omnichannel",
  ])("publish rejects a 21-character step button label on %s", (channel) => {
    expect(collectIssues(node(channel, [textWithLabel(20)]))).toEqual([])
    expect(collectIssues(node(channel, [textWithLabel(21)]))).toEqual([
      {
        code: "custom",
        message: `A sendText button label exceeds the ${channel} maximum of 20 characters.`,
        params: {
          capability: expect.objectContaining({
            actual: 21,
            allowed: 20,
            code: "constraintExceeded",
            constraintId: "maxButtonLabelLength",
            unit: "characters",
          }),
        },
        path: [0, "data", "details", "steps", 0, "buttons", 0, "label"],
      },
    ])
  })

  test("counts an emoji as one character, as the builder does", () => {
    const step = sendTextStepDefaultFn({
      text: "Hi",
      buttons: [buttonStepDefaultFn({ label: `💝${label(19)}` })],
    })
    expect(collectIssues(node("messenger", [step]))).toEqual([])
  })

  test("publish checks card, carousel-card and quick-reply labels", () => {
    const tooLong = buttonStepDefaultFn({ label: label(21) })
    const issues = collectIssues(
      node(
        "messenger",
        [
          { ...sendCardStepDefaultFn(), title: "Card", buttons: [tooLong] },
          {
            ...sendCarouselStepDefaultFn(),
            cards: [
              {
                ...sendCardStepDefaultFn(),
                title: "Card",
                buttons: [buttonStepDefaultFn({ label: "Ok" }), tooLong],
              },
            ],
          },
        ],
        [tooLong],
      ),
    )
    expect(issues.map((issue) => issue.path)).toEqual([
      [0, "data", "details", "quickReplies", 0, "label"],
      [0, "data", "details", "steps", 0, "buttons", 0, "label"],
      [0, "data", "details", "steps", 1, "cards", 0, "buttons", 1, "label"],
    ])
  })
})

describe("flow spec button labels", () => {
  const spec = (channel: string | undefined, length: number) => ({
    formatVersion: 1,
    name: "Labels",
    ...(channel ? { channel } : {}),
    steps: [
      {
        type: "send",
        text: "Hi",
        buttons: [{ text: label(length) }],
      },
    ],
  })

  test("a Telegram spec takes 64 characters", () => {
    expect(flowSpecSchema.safeParse(spec("telegram", 64)).success).toBe(true)
  })

  test("an omnichannel or Messenger spec rejects 21 characters at the button text", () => {
    for (const channel of [undefined, "messenger"]) {
      const result = flowSpecSchema.safeParse(spec(channel, 21))
      expect(result.success).toBe(false)
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({
          path: ["steps", 0, "buttons", 0, "text"],
        }),
      )
    }
  })
})
