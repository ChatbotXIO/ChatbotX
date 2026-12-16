import type {
  SocialContentType,
  SocialProvider,
} from "@chatbotx.io/database/partials"
import {
  COVER_IMAGE_OPTION_KEY,
  VIDEO_COVER_IMAGE_RULES,
  VIDEO_COVER_OPTION_KEYS,
} from "@chatbotx.io/utils/post-publishing"
import { type ComposerState, updateTarget } from "./composer-state"

/** The cover is a frame near the start: the first frame is often black. */
const DEFAULT_COVER_RATIO = 0.1
const DEFAULT_COVER_MAX_MS = 1000

/** The option keys the cover picker owns; the per-channel settings do not show them. */
export const COVER_OPTION_KEYS: ReadonlySet<string> = new Set([
  COVER_IMAGE_OPTION_KEY,
  ...Object.values(VIDEO_COVER_OPTION_KEYS).flatMap((byType) =>
    Object.values(byType ?? {}),
  ),
])

/** One destination's cover settings: the frame it takes, the uploaded image it takes, or both. */
export type CoverTarget = {
  destinationId: string
  /** Option key of the chosen frame; absent when the network takes no frame. */
  frameKey?: string
  /** Option key of the uploaded image; absent when the network takes none. */
  imageKey?: string
  provider: SocialProvider
}

/**
 * The destinations whose cover the picker sets, split by whether their network
 * takes a cover at all. Without `destinationId`: the destinations that follow
 * the shared files. With it: that one destination, which has files of its own.
 */
export const splitByCover = (
  state: ComposerState,
  providerOf: (destinationId: string) => SocialProvider | undefined,
  typeOf: (destinationId: string) => SocialContentType | undefined,
  destinationId?: string,
): { ignoring: SocialProvider[]; using: CoverTarget[] } => {
  const using: CoverTarget[] = []
  const ignoring = new Set<SocialProvider>()
  for (const target of state.targets) {
    if (
      destinationId === undefined
        ? target.media !== null
        : target.destinationId !== destinationId
    ) {
      continue
    }
    const provider = providerOf(target.destinationId)
    const type = typeOf(target.destinationId)
    if (provider === undefined) {
      continue
    }
    const frameKey = type
      ? VIDEO_COVER_OPTION_KEYS[provider]?.[type]
      : undefined
    const imageKey =
      type && VIDEO_COVER_IMAGE_RULES[provider]?.[type]
        ? COVER_IMAGE_OPTION_KEY
        : undefined
    if (frameKey || imageKey) {
      using.push({
        destinationId: target.destinationId,
        ...(frameKey ? { frameKey } : {}),
        ...(imageKey ? { imageKey } : {}),
        provider,
      })
    } else {
      ignoring.add(provider)
    }
  }
  return { ignoring: [...ignoring], using }
}

/** The frame picked for a video with no choice yet: a tenth of the way in, at most a second. */
export const defaultCoverMs = (durationMs: number): number =>
  Math.min(DEFAULT_COVER_MAX_MS, Math.floor(durationMs * DEFAULT_COVER_RATIO))

const optionOf = (
  state: ComposerState,
  destinationId: string,
  key: string,
): ComposerState["targets"][number]["options"][string] | undefined =>
  state.targets.find((target) => target.destinationId === destinationId)
    ?.options[key]

/** The chosen frame of the first destination that has one; `null` while nothing is chosen. */
export const chosenCoverMs = (
  state: ComposerState,
  covers: readonly CoverTarget[],
): number | null => {
  for (const { destinationId, frameKey } of covers) {
    const value = frameKey
      ? optionOf(state, destinationId, frameKey)
      : undefined
    if (typeof value === "number" && value >= 0) {
      return value
    }
  }
  return null
}

/** The uploaded cover image (a library file id) of the first destination that has one; `null` = none. */
export const chosenCoverImageId = (
  state: ComposerState,
  covers: readonly CoverTarget[],
): string | null => {
  for (const { destinationId, imageKey } of covers) {
    const value = imageKey
      ? optionOf(state, destinationId, imageKey)
      : undefined
    if (typeof value === "string" && value !== "") {
      return value
    }
  }
  return null
}

/** Sets the cover frame on every destination that takes one. */
export const withCoverMs = (
  state: ComposerState,
  covers: readonly CoverTarget[],
  ms: number,
): ComposerState =>
  covers.reduce(
    (next, { destinationId, frameKey }) =>
      frameKey
        ? updateTarget(next, destinationId, {
            options: {
              ...next.targets.find(
                (target) => target.destinationId === destinationId,
              )?.options,
              [frameKey]: Math.trunc(ms),
            },
          })
        : next,
    state,
  )

/** Sets (or, with `null`, clears) the uploaded cover image on every destination that takes one. */
export const withCoverImage = (
  state: ComposerState,
  covers: readonly CoverTarget[],
  fileId: string | null,
): ComposerState =>
  covers.reduce((next, { destinationId, frameKey, imageKey }) => {
    if (!imageKey) {
      return next
    }
    const { [imageKey]: _previous, ...rest } =
      next.targets.find((target) => target.destinationId === destinationId)
        ?.options ?? {}
    if (fileId === null) {
      return updateTarget(next, destinationId, { options: rest })
    }
    // An uploaded image wins over a frame (Instagram ignores `thumb_offset`
    // when `cover_url` is set), so a frame chosen before is dropped, not kept
    // as a setting that does nothing.
    const { [frameKey ?? ""]: _frame, ...withoutFrame } = rest
    return updateTarget(next, destinationId, {
      options: { ...withoutFrame, [imageKey]: fileId },
    })
  }, state)

/** What survives "use the shared content": the cover is chosen for the post, not per channel. */
export const coverOptionsOf = (
  options: ComposerState["targets"][number]["options"],
): ComposerState["targets"][number]["options"] =>
  Object.fromEntries(
    Object.entries(options).filter(([key]) => COVER_OPTION_KEYS.has(key)),
  )
