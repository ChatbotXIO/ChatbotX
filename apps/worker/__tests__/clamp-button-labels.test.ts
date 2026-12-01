import { buttonStepDefaultFn } from "@chatbotx.io/flow-config"
import type { SendFlowStepData } from "@chatbotx.io/sdk"
import { describe, expect, test } from "vitest"
import {
  clampButtonLabelsToChannel,
  clampQuickReplyLabelsToChannel,
} from "../src/chat/utils/clamp-button-labels"

const long = "Хочу на консультацію і ще трохи тексту" // 38 characters

const textStep = (labels: string[]) =>
  ({
    id: "1",
    stepType: "sendText",
    text: "Hi",
    buttons: labels.map((label) => buttonStepDefaultFn({ label })),
  }) as unknown as SendFlowStepData

const labelsOf = (step: SendFlowStepData): string[] =>
  "buttons" in step
    ? (step.buttons as { label: string }[]).map((button) => button.label)
    : []

describe("clampButtonLabelsToChannel", () => {
  test("keeps a long label on Telegram", () => {
    const step = textStep([long])
    const result = clampButtonLabelsToChannel(step, "telegram")
    expect(result.clamped).toBe(0)
    expect(result.step).toBe(step)
  })

  test("cuts a long label to 20 characters on Messenger", () => {
    const result = clampButtonLabelsToChannel(
      textStep([long, "Ok"]),
      "messenger",
    )
    expect(result.clamped).toBe(1)
    expect(labelsOf(result.step)).toEqual([
      Array.from(long).slice(0, 20).join(""),
      "Ok",
    ])
  })

  test("never splits an emoji", () => {
    const label = `${"a".repeat(19)}💝💝`
    const result = clampButtonLabelsToChannel(textStep([label]), "whatsapp")
    expect(labelsOf(result.step)).toEqual([`${"a".repeat(19)}💝`])
  })

  test("cuts carousel card labels", () => {
    const step = {
      id: "1",
      stepType: "sendCarousel",
      cards: [
        { title: "Card", buttons: [buttonStepDefaultFn({ label: long })] },
      ],
    } as unknown as SendFlowStepData
    const result = clampButtonLabelsToChannel(step, "instagram")
    expect(result.clamped).toBe(1)
    expect(
      (result.step as unknown as { cards: { buttons: { label: string }[] }[] })
        .cards[0]?.buttons[0]?.label,
    ).toHaveLength(20)
  })

  test("leaves an unknown channel alone", () => {
    const step = textStep([long])
    expect(clampButtonLabelsToChannel(step, "unknown").step).toBe(step)
  })
})

describe("clampQuickReplyLabelsToChannel", () => {
  test("cuts quick replies on a 20-character channel only", () => {
    const quickReplies = [buttonStepDefaultFn({ label: long })]
    expect(
      clampQuickReplyLabelsToChannel(quickReplies, "telegram").quickReplies,
    ).toBe(quickReplies)
    const cut = clampQuickReplyLabelsToChannel(quickReplies, "messenger")
    expect(cut.clamped).toBe(1)
    expect(cut.quickReplies?.[0]?.label).toHaveLength(20)
  })

  test("passes undefined through", () => {
    expect(
      clampQuickReplyLabelsToChannel(undefined, "messenger").quickReplies,
    ).toBeUndefined()
  })
})
