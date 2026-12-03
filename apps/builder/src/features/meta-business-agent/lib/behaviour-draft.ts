import {
  FOLLOW_UP_DELAYS,
  HANDOFF_MESSAGE_MODES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import type { z } from "zod"
import type {
  behaviourResource,
  updateBehaviourShape,
} from "../schema/behaviour"

export type BehaviourResource = z.infer<typeof behaviourResource>
export type HandoffMode = (typeof HANDOFF_MESSAGE_MODES)[number]
export type FollowUpDelay = (typeof FOLLOW_UP_DELAYS)[number]
/** What `updateBehaviour` takes besides the ids: only the fields that change. */
export type BehaviourUpdate = z.input<z.ZodObject<typeof updateBehaviourShape>>

/** The form's editable copy of the behaviour read from Meta. */
export type BehaviourDraft = {
  releaseAfterHandoff: boolean
  handoffMode: HandoffMode
  handoffText: string
  followUpOn: boolean
  /** `null` while follow-up is off, or on with an interval this platform has no label for. */
  followUpDelay: FollowUpDelay | null
  followUpMessage: string
  neverSayPhrases: readonly string[]
}

/** What a draft still needs before it can be saved. */
export type BehaviourDraftIssue =
  | "customMessageRequired"
  | "followUpDelayRequired"

export const DEFAULT_FOLLOW_UP_DELAY: FollowUpDelay = "1h"

export const isFollowUpDelay = (value: unknown): value is FollowUpDelay =>
  FOLLOW_UP_DELAYS.some((delay) => delay === value)

export const isHandoffMode = (value: unknown): value is HandoffMode =>
  HANDOFF_MESSAGE_MODES.some((mode) => mode === value)

export const draftFromResource = (
  resource: BehaviourResource,
): BehaviourDraft => {
  const { followUp, handoffMessage } = resource
  return {
    releaseAfterHandoff: resource.releaseAfterHandoff,
    handoffMode: handoffMessage.mode,
    handoffText: handoffMessage.text ?? "",
    followUpOn: followUp.state === "on",
    followUpDelay: followUp.state === "on" ? followUp.delay : null,
    followUpMessage: followUp.state === "on" ? (followUp.message ?? "") : "",
    neverSayPhrases: resource.neverSayPhrases,
  }
}

/** Meta keeps no handoff message while release is off, so a message is only ever changed (or sent) while it is on. */
const handoffChanged = (base: BehaviourDraft, draft: BehaviourDraft) =>
  draft.releaseAfterHandoff &&
  (base.handoffMode !== draft.handoffMode ||
    (draft.handoffMode === "custom" &&
      base.handoffText.trim() !== draft.handoffText.trim()))

const followUpChanged = (base: BehaviourDraft, draft: BehaviourDraft) =>
  base.followUpOn !== draft.followUpOn ||
  (draft.followUpOn &&
    (base.followUpDelay !== draft.followUpDelay ||
      base.followUpMessage.trim() !== draft.followUpMessage.trim()))

const phrasesChanged = (base: BehaviourDraft, draft: BehaviourDraft) =>
  base.neverSayPhrases.length !== draft.neverSayPhrases.length ||
  base.neverSayPhrases.some(
    (phrase, index) => phrase !== draft.neverSayPhrases[index],
  )

/** The first thing missing from the changed parts of a draft, or null when it can be saved. */
export const draftIssue = (
  base: BehaviourDraft,
  draft: BehaviourDraft,
): BehaviourDraftIssue | null => {
  if (
    handoffChanged(base, draft) &&
    draft.handoffMode === "custom" &&
    !draft.handoffText.trim()
  ) {
    return "customMessageRequired"
  }
  if (
    followUpChanged(base, draft) &&
    draft.followUpOn &&
    draft.followUpDelay === null
  ) {
    return "followUpDelayRequired"
  }
  return null
}

/** Only the parts the user changed: a PATCH leaves the rest as Meta has it. */
export const buildBehaviourUpdate = (
  base: BehaviourDraft,
  draft: BehaviourDraft,
): BehaviourUpdate => ({
  ...(base.releaseAfterHandoff === draft.releaseAfterHandoff
    ? {}
    : { releaseAfterHandoff: draft.releaseAfterHandoff }),
  ...(handoffChanged(base, draft)
    ? {
        handoffMessage: {
          mode: draft.handoffMode,
          text:
            draft.handoffMode === "custom" ? draft.handoffText.trim() : null,
        },
      }
    : {}),
  ...(followUpChanged(base, draft)
    ? {
        followUp:
          draft.followUpOn && draft.followUpDelay !== null
            ? {
                state: "on" as const,
                delay: draft.followUpDelay,
                message: draft.followUpMessage.trim() || null,
              }
            : { state: "off" as const },
      }
    : {}),
  ...(phrasesChanged(base, draft)
    ? { neverSayPhrases: [...draft.neverSayPhrases] }
    : {}),
})

export type IntervalUnit = "hours" | "minutes" | "seconds"
export type IntervalDescription = { unit: IntervalUnit; count: number }

const SECONDS_PER_HOUR = 3600
const SECONDS_PER_MINUTE = 60

/** A plain duration for an interval that has no preset label. */
export const describeInterval = (seconds: number): IntervalDescription => {
  if (seconds >= SECONDS_PER_HOUR && seconds % SECONDS_PER_HOUR === 0) {
    return { unit: "hours", count: seconds / SECONDS_PER_HOUR }
  }
  if (seconds >= SECONDS_PER_MINUTE && seconds % SECONDS_PER_MINUTE === 0) {
    return { unit: "minutes", count: seconds / SECONDS_PER_MINUTE }
  }
  return { unit: "seconds", count: seconds }
}
