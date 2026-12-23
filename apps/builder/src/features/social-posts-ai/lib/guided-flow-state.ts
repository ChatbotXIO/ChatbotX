import type { SocialProvider } from "@chatbotx.io/database/partials"
import type { guidedFlowStateSchema } from "@chatbotx.io/utils/post-ai-studio"
import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import { isVideoOnly } from "@chatbotx.io/utils/post-review"
import type { z } from "zod"
import {
  applyTextPerProvider,
  type ComposerMedia,
  type ComposerState,
  EMPTY_COMPOSER_STATE,
  isTargetTimeValid,
  toggleDestination,
} from "@/features/social-posts/lib/composer-state"
import type { autoDraftResource } from "../schema"
import type { CarouselDraft } from "./carousel-slides"
import { placeVideo } from "./place-video"
import { fillFactInText } from "./prompt-draft"
import { type SavedFiles, swapSavedFiles } from "./saved-files"
import { scenesOfSuggestion, type VideoScene } from "./video-scenes"

/** What the flow keeps, and what a half-made draft stores on the server (`SocialPost.aiStudio.guided`). */
export type GuidedFlowState = z.infer<typeof guidedFlowStateSchema>
export type GuidedStep = GuidedFlowState["step"]
export type GuidedTime = GuidedFlowState["time"]

export type GuidedVariant = GuidedFlowState["variants"][number]

export type AutoDraftResult = z.infer<typeof autoDraftResource>

export type GuidedFlowAction =
  | { type: "pickIdea"; idea: PostIdea }
  | { type: "setOpenings"; openings: string[] }
  | { type: "pickOpening"; opening: string }
  | {
      type: "setDraft"
      variants: GuidedVariant[]
      missingFacts: string[]
    }
  | { type: "editVariant"; provider: GuidedVariant["provider"]; text: string }
  | { type: "fillFact"; name: string; value: string }
  | { type: "setMedia"; media: ComposerMedia[] }
  | { type: "setCarousel"; carousel: CarouselDraft }
  | { type: "setScenes"; scenes: VideoScene[] }
  | { type: "setVideoMedia"; media: ComposerMedia[] }
  | { type: "savedFiles"; saved: SavedFiles }
  | { type: "setLanguage"; language: string | null }
  | { type: "setLength"; length: PostLength | null }
  | { type: "setTime"; time: GuidedTime }
  | { type: "setDestinations"; destinationIds: string[] }
  | { type: "chooseForMe"; result: AutoDraftResult }
  | { type: "goTo"; step: GuidedStep }

export const initialGuidedFlowState = (
  destinationIds: string[],
): GuidedFlowState => ({
  destinationIds,
  furthestStep: 1,
  idea: null,
  media: [],
  missingFacts: [],
  opening: null,
  openings: [],
  step: 1,
  time: null,
  variants: [],
})

/** The `[NAME]` gaps still in the words, found by code: the AI's own list is not trusted. */
const missingOf = (variants: readonly GuidedVariant[]): string[] => [
  ...new Set(variants.flatMap((variant) => findPlaceholders(variant.text))),
]

/** A file known by address only (a product's image, the server's pick), as a file of the post. */
export const mediaOfUrl = (url: string): ComposerMedia => ({
  id: null,
  kind: "image",
  mimeType: "image/*",
  name: url.split("/").pop() ?? url,
  url,
})

const mediaOfAutoDraft = (result: AutoDraftResult): ComposerMedia[] =>
  result.media.flatMap((media) => (media.url ? [mediaOfUrl(media.url)] : []))

/**
 * The flow's reducer. A step reached stays open (the rail lets the seller go
 * back to step 1 and forward again); a choice that throws away what the later
 * steps were built on (another idea, another opening) closes them again.
 */
export const guidedFlowReducer = (
  state: GuidedFlowState,
  action: GuidedFlowAction,
): GuidedFlowState => {
  const next = nextState(state, action)
  return next.step > next.furthestStep
    ? { ...next, furthestStep: next.step }
    : next
}

const nextState = (
  state: GuidedFlowState,
  action: GuidedFlowAction,
): GuidedFlowState => {
  switch (action.type) {
    case "pickIdea":
      // The same idea again keeps the openings and the draft already made.
      return JSON.stringify(state.idea) === JSON.stringify(action.idea)
        ? { ...state, step: 2 }
        : {
            ...state,
            furthestStep: 2,
            idea: action.idea,
            missingFacts: [],
            opening: null,
            openings: [],
            step: 2,
            variants: [],
          }
    case "setOpenings":
      return {
        ...state,
        furthestStep: state.step,
        opening: action.openings[0] ?? null,
        openings: action.openings,
        variants: [],
        missingFacts: [],
      }
    case "pickOpening":
      return action.opening === state.opening
        ? state
        : {
            ...state,
            furthestStep: state.step,
            missingFacts: [],
            opening: action.opening,
            variants: [],
          }
    case "setDraft":
      return {
        ...state,
        missingFacts: action.missingFacts,
        variants: action.variants,
      }
    case "editVariant": {
      const variants = state.variants.map((variant) =>
        variant.provider === action.provider
          ? { ...variant, text: action.text }
          : variant,
      )
      return { ...state, missingFacts: missingOf(variants), variants }
    }
    case "fillFact": {
      const variants = state.variants.map((variant) => ({
        ...variant,
        text: fillFactInText(variant.text, action.name, action.value),
      }))
      return { ...state, missingFacts: missingOf(variants), variants }
    }
    case "setMedia":
      return { ...state, media: action.media }
    case "setCarousel":
      return { ...state, carousel: action.carousel }
    case "setScenes":
      return { ...state, scenes: action.scenes }
    case "setVideoMedia":
      return { ...state, videoMedia: action.media }
    case "savedFiles":
      return { ...state, media: swapSavedFiles(state.media, action.saved) }
    case "setLanguage":
      return state.language === action.language
        ? state
        : { ...state, language: action.language }
    case "setLength":
      return { ...state, length: action.length }
    case "setTime":
      return { ...state, time: action.time }
    case "setDestinations":
      return { ...state, destinationIds: action.destinationIds }
    case "chooseForMe": {
      const media = mediaOfAutoDraft(action.result)
      return {
        ...state,
        idea: action.result.idea,
        media,
        missingFacts: action.result.missingFacts,
        opening: action.result.opening,
        openings: action.result.opening ? [action.result.opening] : [],
        scenes: action.result.scenes
          ? scenesOfSuggestion(action.result.scenes, media)
          : undefined,
        step: 5,
        time: action.result.time ? { at: action.result.time.at } : null,
        variants: action.result.variants,
      }
    }
    case "goTo":
      return { ...state, step: action.step }
    default:
      return state
  }
}

/**
 * The composer's state for the flow's choices: each destination gets the
 * words written for its network, and the first version stands as the shared
 * text (the fallback for a destination without a version of its own).
 */
export const toComposerState = (
  state: GuidedFlowState,
  providerOf: (destinationId: string) => SocialProvider | undefined,
): ComposerState => {
  const composer = applyTextPerProvider(
    state.destinationIds.reduce(toggleDestination, {
      ...EMPTY_COMPOSER_STATE,
      media: state.media,
      text: state.variants[0]?.text ?? "",
    }),
    state.variants,
    providerOf,
  )
  const video = state.videoMedia ?? []
  const isVideoOnlyTarget = (destinationId: string) => {
    const provider = providerOf(destinationId)
    return provider !== undefined && isVideoOnly(provider)
  }
  // The video belongs to the pages that take video only (their own files);
  // the shared files, the images, stay as they are. With no such page it is
  // not placed at all (the destinations changed since it was made).
  return video.length > 0 &&
    composer.targets.some((target) => isVideoOnlyTarget(target.destinationId))
    ? placeVideo(composer, video, isVideoOnlyTarget)
    : composer
}

/** A chosen time that is too close or already past cannot be scheduled: it counts as not chosen. */
export const usableTime = (time: GuidedTime): GuidedTime => {
  if (typeof time !== "object" || time === null) {
    return time
  }
  return isTargetTimeValid(new Date(time.at)) ? time : null
}

/** Something the seller has made that a draft can keep: words, or a chosen file. */
export const hasSavableContent = (state: GuidedFlowState): boolean =>
  (state.variants.length > 0 ||
    state.media.length > 0 ||
    (state.videoMedia?.length ?? 0) > 0) &&
  state.destinationIds.length > 0
