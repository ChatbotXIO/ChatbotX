import {
  countMessageCharacters,
  getChannelFlowPolicy,
} from "@chatbotx.io/flow-config"
import type { SendFlowStepData } from "@chatbotx.io/sdk"

type Labelled = { label: string }

/**
 * Cuts one label to `limit` characters, counted as publish counts them (code
 * points), so an emoji is never split in half.
 */
const clampLabel = (label: string, limit: number): string =>
  countMessageCharacters(label) > limit
    ? Array.from(label).slice(0, limit).join("")
    : label

const clampButtons = <Button extends Labelled>(
  buttons: Button[],
  limit: number,
): { buttons: Button[]; clamped: number } => {
  let clamped = 0
  const next = buttons.map((button) => {
    const label = clampLabel(button.label, limit)
    if (label === button.label) {
      return button
    }
    clamped += 1
    return { ...button, label }
  })
  return { buttons: clamped > 0 ? next : buttons, clamped }
}

const labelLimitFor = (channel: string): number | undefined =>
  getChannelFlowPolicy(channel)?.limits.buttonLabel

export type ClampedButtonLabels = {
  step: SendFlowStepData
  /** Labels cut on the step's own buttons plus every card's. */
  clamped: number
}

/**
 * Cuts every step and card button label to the RESOLVED channel's
 * `limits.buttonLabel`.
 *
 * Publish checks a node's labels against the channel it was authored for, but
 * nothing at runtime stops a node reaching a contact on another channel (a
 * `startAnotherNode` jump, a broadcast), so a 64-character Telegram label can
 * reach Messenger, whose API rejects a button title over 20 characters. An
 * unknown channel, or a step whose labels all fit, is returned unchanged.
 */
export const clampButtonLabelsToChannel = (
  step: SendFlowStepData,
  channel: string,
): ClampedButtonLabels => {
  const limit = labelLimitFor(channel)
  if (limit === undefined) {
    return { step, clamped: 0 }
  }

  let clamped = 0
  let next = step

  if ("buttons" in next && Array.isArray(next.buttons)) {
    const result = clampButtons(next.buttons as Labelled[], limit)
    if (result.clamped > 0) {
      clamped += result.clamped
      next = { ...next, buttons: result.buttons } as SendFlowStepData
    }
  }

  if ("cards" in next && Array.isArray(next.cards)) {
    let cardsChanged = false
    const cards = next.cards.map((card) => {
      if (!("buttons" in card && Array.isArray(card.buttons))) {
        return card
      }
      const result = clampButtons(card.buttons as Labelled[], limit)
      if (result.clamped === 0) {
        return card
      }
      cardsChanged = true
      clamped += result.clamped
      return { ...card, buttons: result.buttons }
    })
    if (cardsChanged) {
      next = { ...next, cards } as SendFlowStepData
    }
  }

  return { step: next, clamped }
}

/** The quick-reply counterpart of `clampButtonLabelsToChannel`. */
export const clampQuickReplyLabelsToChannel = <Button extends Labelled>(
  quickReplies: Button[] | undefined,
  channel: string,
): { quickReplies: Button[] | undefined; clamped: number } => {
  const limit = labelLimitFor(channel)
  if (!quickReplies || limit === undefined) {
    return { quickReplies, clamped: 0 }
  }
  const result = clampButtons(quickReplies, limit)
  return { quickReplies: result.buttons, clamped: result.clamped }
}
