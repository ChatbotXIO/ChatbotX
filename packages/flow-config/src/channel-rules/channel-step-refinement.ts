import { channelTypes } from "@chatbotx.io/utils/channel"
import type { z } from "zod"
import type { FlowAuthoringError } from "../authoring/errors"
import { nodeTypeSchema } from "../nodes/base"
import type { FlowVersionSchema } from "../nodes/index"
import { getSendMessageChannel } from "../nodes/send-message"
import { type StepType, stepTypes } from "../steps/step-action"
import {
  splitWaTemplateStepButtons,
  WA_TEMPLATE_QUICK_REPLY_MAX,
} from "../steps/wa-template-utils"
import { flowValidationCodes } from "../validation-codes"
import { resolveStepValidator } from "./channel-validator"
import { countMessageCharacters } from "./characters"
import {
  buttonContainers,
  CHANNEL_FLOW_POLICIES,
  CHANNEL_POLICY_VERSION,
  type ChannelFlowPolicy,
  getButtonCountLimit,
  getQuickReplyCountLimit,
  stepSupport,
} from "./policies"
import { isTiktokQuickReplyCardTitleTooLong } from "./tiktok-text-rules"
import { channelAwareStepValidators } from "./validators"

type TooLongButtonLabel = { actual: number; index: number }

/**
 * The buttons whose label is longer than the channel allows. The button
 * schema only caps a label at `BUTTON_LABEL_MAX` (the widest channel), so this
 * is where a 20-character channel rejects a label Telegram would take.
 */
const findTooLongButtonLabels = (
  buttons: unknown,
  allowed: number,
): TooLongButtonLabel[] => {
  if (!Array.isArray(buttons)) {
    return []
  }

  return buttons.flatMap((button: unknown, index) => {
    const label =
      typeof button === "object" && button !== null && "label" in button
        ? button.label
        : undefined
    if (typeof label !== "string") {
      return []
    }
    const actual = countMessageCharacters(label)
    return actual > allowed ? [{ actual, index }] : []
  })
}

const buttonLabelIssue = (props: {
  actual: number
  allowed: number
  block: string
  channel: string
}) => {
  const capability = {
    ...props,
    code: flowValidationCodes.constraintExceeded,
    constraintId: "maxButtonLabelLength",
    policyVersion: CHANNEL_POLICY_VERSION,
    unit: "characters",
  }
  return {
    capability,
    message: `A ${props.block} button label exceeds the ${props.channel} maximum of ${props.allowed} characters.`,
  }
}

type ButtonCount = {
  buttons: unknown[]
  quickRepliesCauseOverflow: boolean
  total: number
}

/** A template's buttons are capped by Meta's template rules, not the channel's. */
const getStepButtonLimit = (
  policy: ChannelFlowPolicy,
  stepType: StepType,
): number => {
  if (stepType === stepTypes.enum.sendWaTemplateMessage) {
    return WA_TEMPLATE_QUICK_REPLY_MAX
  }
  return getButtonCountLimit(
    policy,
    stepType === stepTypes.enum.sendCard
      ? buttonContainers.card
      : buttonContainers.step,
  )
}

/** The step's buttons the contact receives: a template's status branches are never sent. */
const getDeliveredButtons = (step: {
  buttons?: unknown
  stepType: StepType
}): unknown[] => {
  const buttons: unknown[] = Array.isArray(step.buttons) ? step.buttons : []
  return step.stepType === stepTypes.enum.sendWaTemplateMessage
    ? splitWaTemplateStepButtons(buttons).quickReplyButtons
    : buttons
}

const checkButtonCount = (
  step: { buttons?: unknown; stepType: StepType },
  quickReplyCount: number,
  quickRepliesShareButtonSlots: boolean,
  limit: number,
): ButtonCount => {
  const buttons = getDeliveredButtons(step)
  const isTextStep = step.stepType === stepTypes.enum.sendText
  const countedQuickReplies =
    isTextStep && quickRepliesShareButtonSlots ? quickReplyCount : 0
  const total = buttons.length + countedQuickReplies

  return {
    buttons,
    quickRepliesCauseOverflow:
      countedQuickReplies > 0 && total > limit && buttons.length <= limit,
    total,
  }
}

/**
 * Rejects publish, restore, and import graphs whose channel cannot deliver a
 * configured message step.
 */
export const refineStepsByChannel = (
  nodes: FlowVersionSchema[],
  ctx: z.RefinementCtx,
): void => {
  nodes.forEach((node, nodeIndex) => {
    if (node.type !== nodeTypeSchema.enum.sendMessage) {
      return
    }

    const channel = getSendMessageChannel(node)

    const policy = CHANNEL_FLOW_POLICIES[channel]
    const quickReplyCount = node.data.details.quickReplies.length
    let quickReplyOverflowReported = false
    const labelLimit = policy.limits.buttonLabel

    for (const { actual, index } of findTooLongButtonLabels(
      node.data.details.quickReplies,
      labelLimit,
    )) {
      const { capability, message } = buttonLabelIssue({
        actual,
        allowed: labelLimit,
        block: "quickReply",
        channel,
      })
      ctx.addIssue({
        code: "custom",
        message,
        params: { capability },
        path: [nodeIndex, "data", "details", "quickReplies", index, "label"],
      })
    }

    const quickReplyLimit = getQuickReplyCountLimit(policy)
    if (quickReplyCount > quickReplyLimit) {
      ctx.addIssue({
        code: "custom",
        message: `The ${channel} channel allows at most ${quickReplyLimit} quick replies`,
        path: [nodeIndex, "data", "details", "quickReplies"],
      })
    }

    node.data.details.steps.forEach((step, stepIndex) => {
      const addStepIssue = (
        message: string,
        path: PropertyKey[],
        capability?: FlowAuthoringError["capability"],
      ): void => {
        ctx.addIssue({
          code: "custom",
          message,
          path: [nodeIndex, "data", "details", "steps", stepIndex, ...path],
          params: capability ? { capability } : undefined,
        })
      }

      if (policy.steps[step.stepType] === stepSupport.unsupported) {
        addStepIssue(
          `The ${channel} channel does not support ${step.stepType}.`,
          [],
          {
            block: step.stepType,
            channel,
            code: flowValidationCodes.unsupportedBlock,
            policyVersion: CHANNEL_POLICY_VERSION,
          },
        )
        return
      }

      const maxButtonCountIssue = (actual: number, allowed: number) => {
        const capability = {
          actual,
          allowed,
          block: step.stepType,
          channel,
          code: flowValidationCodes.constraintExceeded,
          constraintId: "maxButtonCount",
          policyVersion: CHANNEL_POLICY_VERSION,
          unit: "buttons",
        }
        return {
          capability,
          message: `${step.stepType} exceeds the ${channel} maximum of ${capability.allowed} ${capability.unit}.`,
        }
      }

      const reportTooLongLabels = (
        buttons: unknown,
        path: PropertyKey[],
      ): void => {
        for (const { actual, index } of findTooLongButtonLabels(
          buttons,
          labelLimit,
        )) {
          const { capability, message } = buttonLabelIssue({
            actual,
            allowed: labelLimit,
            block: step.stepType,
            channel,
          })
          addStepIssue(message, [...path, index, "label"], capability)
        }
      }

      reportTooLongLabels("buttons" in step ? step.buttons : undefined, [
        "buttons",
      ])
      if (step.stepType === stepTypes.enum.sendCarousel) {
        step.cards.forEach((card, cardIndex) => {
          reportTooLongLabels(card.buttons, ["cards", cardIndex, "buttons"])
        })
      }

      // A card's buttons — a sendCard step, or each card of a sendCarousel —
      // have the policy's card limit, never the step one.
      if (step.stepType === stepTypes.enum.sendCarousel) {
        const allowed = getButtonCountLimit(policy, buttonContainers.card)
        step.cards.forEach((card, cardIndex) => {
          if (card.buttons.length > allowed) {
            const issue = maxButtonCountIssue(card.buttons.length, allowed)
            addStepIssue(
              issue.message,
              ["cards", cardIndex, "buttons"],
              issue.capability,
            )
          }
        })
      }

      const buttonLimit = getStepButtonLimit(policy, step.stepType)
      const buttonCount = checkButtonCount(
        step,
        quickReplyCount,
        policy.quickRepliesShareButtonSlots,
        buttonLimit,
      )
      if (buttonCount.total > buttonLimit) {
        const { capability, message } = maxButtonCountIssue(
          buttonCount.total,
          buttonLimit,
        )

        if (
          buttonCount.quickRepliesCauseOverflow &&
          !quickReplyOverflowReported
        ) {
          quickReplyOverflowReported = true
          ctx.addIssue({
            code: "custom",
            message,
            params: { capability },
            path: [nodeIndex, "data", "details", "quickReplies"],
          })
        } else if (!buttonCount.quickRepliesCauseOverflow) {
          addStepIssue(message, ["buttons"], capability)
        }
      }

      if (
        channel === channelTypes.enum.tiktok &&
        step.stepType === stepTypes.enum.sendText &&
        isTiktokQuickReplyCardTitleTooLong({ step, quickReplyCount })
      ) {
        addStepIssue(flowValidationCodes.tiktokCardTitleTooLong, ["text"])
      }

      const validator = channelAwareStepValidators[step.stepType]
      if (!validator) {
        return
      }

      const result = resolveStepValidator(validator, channel).safeParse(step)
      if (result.success) {
        return
      }

      for (const issue of result.error.issues) {
        addStepIssue(issue.message, issue.path)
      }
    })
  })
}
