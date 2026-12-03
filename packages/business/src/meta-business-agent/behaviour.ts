import type {
  AgentSettings,
  AgentSettingsPatch,
  FollowupOn,
  FollowupPatch,
} from "@chatbotx.io/integration-meta-business-agent"
import { validationException } from "../errors"
import { putSettings } from "./audience"
import { FOLLOW_UP_DELAYS, type HANDOFF_MESSAGE_MODES } from "./constants"
import {
  callMeta,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runLockedWrite,
} from "./runtime"
import { blankToNull } from "./schema"
import { readSettings } from "./status"

export type FollowUpDelay = (typeof FOLLOW_UP_DELAYS)[number]

const SECONDS_BY_DELAY: Record<
  FollowUpDelay,
  FollowupOn["followup_interval_in_seconds"]
> = {
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "8h": 28_800,
  "24h": 86_400,
}

export type HandoffMessageMode = (typeof HANDOFF_MESSAGE_MODES)[number]

type MetaHandoffSelection = NonNullable<
  NonNullable<AgentSettings["handoff"]>["message_selection"]
>

const MODE_BY_SELECTION: Record<MetaHandoffSelection, HandoffMessageMode> = {
  DEFAULT: "default",
  AGENT: "aiWritten",
  CUSTOM: "custom",
}

const SELECTION_BY_MODE: Record<HandoffMessageMode, MetaHandoffSelection> = {
  default: "DEFAULT",
  aiWritten: "AGENT",
  custom: "CUSTOM",
}

const DEFAULT_HANDOFF_MODE: HandoffMessageMode = "default"

export type HandoffMessage = { mode: HandoffMessageMode; text: string | null }

export type FollowUpOff = { state: "off" }
export type FollowUpOn = {
  state: "on"
  /** `null` when Meta reports an interval this version has no label for (see `intervalSeconds`). */
  delay: FollowUpDelay | null
  intervalSeconds: number
  message: string | null
}
/** Turning follow-up on needs a delay; the message is optional. */
export type FollowUpOnInput = {
  state: "on"
  delay: FollowUpDelay
  message?: string | null
}

export type Behaviour = {
  /** The AI releases control after its handoff message (`handoff.enabled`). */
  releaseAfterHandoff: boolean
  handoffMessage: HandoffMessage
  followUp: FollowUpOff | FollowUpOn
  neverSayPhrases: string[]
}

/** A partial update: an omitted part keeps its value. */
export type BehaviourPatch = {
  releaseAfterHandoff?: boolean
  handoffMessage?: HandoffMessage
  followUp?: FollowUpOff | FollowUpOnInput
  neverSayPhrases?: string[]
}

const delayFromSeconds = (seconds: number): FollowUpDelay | null =>
  FOLLOW_UP_DELAYS.find(
    (candidate) => SECONDS_BY_DELAY[candidate] === seconds,
  ) ?? null

/** Meta omits `followup` once it is off, and interval `0` is off too: there is no "not configured" value. */
const toFollowUp = (settings: AgentSettings): FollowUpOff | FollowUpOn => {
  const { followup } = settings
  const seconds = followup?.followup_interval_in_seconds
  if (!followup?.enabled || seconds === 0) {
    return { state: "off" }
  }
  const intervalSeconds = seconds ?? 0
  return {
    state: "on",
    delay: delayFromSeconds(intervalSeconds),
    intervalSeconds,
    message: blankToNull(followup.message),
  }
}

/**
 * Meta omits the whole `handoff` object once it is off, as it does `followup`,
 * and keeps no message while off (verified live): a missing `handoff` is
 * release off with the default message.
 */
export const toBehaviour = (settings: AgentSettings): Behaviour => {
  const { handoff } = settings
  const mode = handoff?.message_selection
    ? MODE_BY_SELECTION[handoff.message_selection]
    : DEFAULT_HANDOFF_MODE
  return {
    releaseAfterHandoff: handoff?.enabled ?? false,
    handoffMessage: {
      mode,
      text: mode === "custom" ? blankToNull(handoff?.message) : null,
    },
    followUp: toFollowUp(settings),
    neverSayPhrases: settings.never_say_phrases ?? [],
  }
}

const validatePatch = (patch: BehaviourPatch): void => {
  const { handoffMessage, neverSayPhrases } = patch
  if (handoffMessage?.mode === "custom" && !blankToNull(handoffMessage.text)) {
    throw validationException(
      "handoffMessage",
      "Write the message the AI sends when it hands the chat over",
    )
  }
  if (neverSayPhrases?.some((phrase) => phrase.trim() === "")) {
    throw validationException(
      "neverSayPhrases",
      "A phrase to avoid cannot be empty",
    )
  }
}

const toFollowUpBody = (
  followUp: FollowUpOff | FollowUpOnInput,
): FollowupPatch => {
  if (followUp.state === "off") {
    return { enabled: false }
  }
  const message = blankToNull(followUp.message)
  return {
    enabled: true,
    followup_interval_in_seconds: SECONDS_BY_DELAY[followUp.delay],
    ...(message === null ? {} : { message }),
  }
}

/**
 * The PUT for the changed parts only, each as a whole nested object: `handoff`
 * always carries `enabled` (Meta rejects it without), and an enabled follow-up
 * always carries its interval, because Meta shows nothing of the previous value
 * once it was switched off.
 */
const toSettingsPatch = (
  current: Behaviour,
  patch: BehaviourPatch,
): AgentSettingsPatch => {
  const body: AgentSettingsPatch = {}
  if (
    patch.releaseAfterHandoff !== undefined ||
    patch.handoffMessage !== undefined
  ) {
    const message = patch.handoffMessage ?? current.handoffMessage
    body.handoff = {
      enabled: patch.releaseAfterHandoff ?? current.releaseAfterHandoff,
      message_selection: SELECTION_BY_MODE[message.mode],
      ...(message.mode === "custom" && message.text !== null
        ? { message: message.text }
        : {}),
    }
  }
  if (patch.followUp) {
    body.followup = toFollowUpBody(patch.followUp)
  }
  if (patch.neverSayPhrases) {
    body.never_say_phrases = patch.neverSayPhrases.map((phrase) =>
      phrase.trim(),
    )
  }
  return body
}

/**
 * Whether what Meta reports holds a settings PUT, judged through `toBehaviour`
 * (the view the settings are read through), for the parts the body changed. The
 * expected view is the settings before, with the body applied; so an omitted
 * default message, a follow-up at interval 0 and an omitted `followup` or
 * `handoff` (both omitted by Meta once off) match what they mean, and an omitted
 * `handoff` does not confirm an enabled one.
 */
const confirmsBody =
  (before: AgentSettings, body: AgentSettingsPatch) =>
  (reported: AgentSettings): boolean => {
    const expected = toBehaviour({
      ...before,
      ...body,
      handoff: body.handoff
        ? { ...before.handoff, ...body.handoff }
        : before.handoff,
      // A follow-up sent without a message keeps whatever message Meta shows.
      followup:
        body.followup && !("message" in body.followup)
          ? { ...body.followup, message: reported.followup?.message }
          : (body.followup ?? before.followup),
    })
    const actual = toBehaviour(reported)
    const fields: (keyof Behaviour)[] = []
    if (body.handoff) {
      fields.push("releaseAfterHandoff")
      // Meta keeps no handoff message while release is off: only an enabled one is compared.
      if (body.handoff.enabled) {
        fields.push("handoffMessage")
      }
    }
    if (body.followup) {
      fields.push("followUp")
    }
    if (body.never_say_phrases) {
      fields.push("neverSayPhrases")
    }
    return fields.every(
      (field) =>
        JSON.stringify(actual[field]) === JSON.stringify(expected[field]),
    )
  }

const getBehaviour = async (
  request: MetaBusinessAgentRequest,
): Promise<Behaviour> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    toBehaviour(await readSettings(request, target)),
  )
}

/**
 * Reads the current settings, merges the supplied parts and PUTs them, all under
 * the settings lock. An unknown outcome counts only when Meta now reports every sent value.
 */
const updateBehaviour = async (
  request: MetaBusinessAgentRequest,
  patch: BehaviourPatch,
): Promise<Behaviour> => {
  validatePatch(patch)
  const target = await requireTarget(request)
  try {
    return await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "write",
      async () => {
        const before = await readSettings(request, target)
        const current = toBehaviour(before)
        if (
          patch.handoffMessage !== undefined &&
          patch.releaseAfterHandoff === undefined &&
          !current.releaseAfterHandoff
        ) {
          throw validationException(
            "handoffMessage",
            "Turn on letting go after handoff to choose the handoff message: Meta keeps none while it is off",
          )
        }
        const body = toSettingsPatch(current, patch)
        if (Object.keys(body).length === 0) {
          return current
        }
        return toBehaviour(
          await putSettings(request, target, body, confirmsBody(before, body)),
        )
      },
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

/** Handoff, follow-up and the phrases the AI never says. */
export const metaBusinessAgentBehaviourOperations = {
  getBehaviour,
  updateBehaviour,
}
