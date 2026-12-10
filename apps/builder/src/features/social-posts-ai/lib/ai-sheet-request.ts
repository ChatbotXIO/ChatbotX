import type { SocialProvider } from "@chatbotx.io/database/partials"
import type { z } from "zod"
import type { AiTone } from "@/features/social-posts/hooks/use-ai-assist-labels"
import type { generatePostTextFields } from "../schema"
import {
  MAX_AI_INPUT_CHARS,
  MAX_PREVIOUS_CHARS,
  PREVIOUS_VERSIONS_USED,
} from "./limits"

type AiRequest = Omit<z.input<typeof generatePostTextFields>, "idempotencyKey">

/** Why the sheet was opened: the chip the seller pressed. */
export type SheetIntent = "better" | "opening" | "perChannel"

/** What one call asks: the first try of the intent, or one of the quick changes inside the sheet. */
export type SheetAction = "first" | "again" | "shorter" | "playful" | "hashtags"

/** Two versions to choose from; a choice of one is no choice. */
const VERSIONS_SHOWN = 2

export type SheetRequestInput = {
  action: SheetAction
  destinationIds: string[]
  emoji: boolean
  intent: SheetIntent
  /** The seller's own words when the sheet opened: what "Try again" must differ from. */
  original: string
  providers: SocialProvider[]
  /** Versions shown so far, oldest first. */
  shown: readonly string[]
  /** The text this call works on: the seller's words, or the version they chose. */
  text: string
  /** The seller's tone choice from Options, or none. */
  tone: AiTone | undefined
}

/**
 * The `generate` call of the sheet; one call per press. The first try and
 * "Try again" work on the seller's own words, a quick change on the version
 * chosen. "Add hashtags" only asks for tags, so the words stay as they are.
 */
export const sheetRequestOf = (props: SheetRequestInput): AiRequest => {
  const text = props.text.slice(0, MAX_AI_INPUT_CHARS)
  const common = {
    destinationIds: props.destinationIds,
    providers: props.providers.length > 0 ? props.providers : undefined,
    text,
  }
  if (props.action === "hashtags") {
    return { ...common, mode: "hashtags" }
  }
  const opening =
    props.intent === "opening" &&
    (props.action === "first" || props.action === "again")
  const mustDiffer = props.action === "again" || opening
  const previous = mustDiffer
    ? [props.original, ...props.shown]
        .map((item) => item.slice(0, MAX_PREVIOUS_CHARS))
        .slice(-PREVIOUS_VERSIONS_USED)
    : undefined
  const perChannel = props.intent === "perChannel"
  const styled = {
    ...common,
    emoji: props.emoji,
    perNetwork: perChannel ? true : undefined,
    previous,
    variants: perChannel ? undefined : VERSIONS_SHOWN,
  }
  if (opening) {
    return { ...styled, focus: "opening", mode: "rewrite" }
  }
  if (props.action === "shorter") {
    return { ...styled, mode: "shorten" }
  }
  const tone = props.action === "playful" ? "playful" : props.tone
  return tone
    ? { ...styled, mode: "tone", tone }
    : { ...styled, mode: "rewrite" }
}
