import type { SocialProvider } from "@chatbotx.io/database/partials"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import {
  applyTextPerProvider,
  type ComposerMedia,
  type ComposerState,
  type ComposerTarget,
} from "@/features/social-posts/lib/composer-state"
import { readText, writeText } from "./browser-store"
import {
  MAX_AI_INPUT_CHARS,
  MAX_PREVIOUS_CHARS,
  PREVIOUS_VERSIONS_USED,
} from "./limits"
import { uniqueProviders } from "./writing-defaults"

const typedKey = (workspaceId: string) => `posts-ai-prompt:${workspaceId}`

// What was typed before any post exists stays in this tab's session storage:
// it is not a post's state (the server keeps that, `SocialPost.aiStudio`), and
// a storage that is missing or full only loses the half-typed sentence.

/** What was typed in the Posts page box, kept so leaving to connect a page or an AI loses nothing. */
export const rememberTypedPrompt = (
  workspaceId: string,
  prompt: string,
): void => writeText(typedKey(workspaceId), prompt || null)

export const readTypedPrompt = (workspaceId: string): string =>
  (readText(typedKey(workspaceId)) ?? "").slice(0, MAX_AI_INPUT_CHARS)

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const textsOf = (state: ComposerState): string[] => [
  state.text,
  ...state.targets.flatMap((target) => [
    target.customised ? target.text : "",
    ...target.parts,
    target.firstComment,
  ]),
]

/** The `[NAME]` gaps still in the post, each once: the AI never invents a price or a date. */
export const missingFactsOf = (state: ComposerState): string[] => [
  ...new Set(textsOf(state).flatMap(findPlaceholders)),
]

export const fillFactInText = (
  text: string,
  name: string,
  value: string,
): string =>
  text.replace(
    new RegExp(`\\[\\s*${escapeRegExp(name)}\\s*\\](?!\\()`, "g"),
    () => value,
  )

/** Puts the seller's answer in place of `[NAME]` in the shared text and in every destination. */
export const fillMissingFact = (
  state: ComposerState,
  name: string,
  value: string,
): ComposerState => ({
  ...state,
  targets: state.targets.map(
    (target): ComposerTarget => ({
      ...target,
      firstComment: fillFactInText(target.firstComment, name, value),
      parts: target.parts.map((part) => fillFactInText(part, name, value)),
      text: fillFactInText(target.text, name, value),
    }),
  ),
  text: fillFactInText(state.text, name, value),
})

/** The networks of the post's destinations, without duplicates and in a stable order. */
export const providersOfState = (
  state: ComposerState,
  providerOf: (destinationId: string) => SocialProvider | undefined,
): SocialProvider[] =>
  uniqueProviders(
    state.targets.flatMap((target) => {
      const provider = providerOf(target.destinationId)
      return provider ? [provider] : []
    }),
  )

/** Whether a destination has words of its own, which a shared rewrite replaces. */
export const hasOwnText = (state: ComposerState): boolean =>
  state.targets.some((target) => target.customised && target.text.trim() !== "")

/** The text the seller sees, as one string: it changes when the seller or the AI changes any destination's words. */
export const draftTextSignature = (state: ComposerState): string =>
  JSON.stringify(textsOf(state))

/** The distinct versions of the post's text as they are now, for "write again" to differ from. */
export const currentVersions = (state: ComposerState): string[] => [
  ...new Set(
    [
      state.text,
      ...state.targets.map((target) => (target.customised ? target.text : "")),
    ]
      .map((text) => text.trim().slice(0, MAX_PREVIOUS_CHARS))
      .filter(Boolean),
  ),
]

/** Adds the versions shown now to those shown before, keeping the latest ones the server uses. */
export const withShownVersions = (
  earlier: readonly string[],
  state: ComposerState,
): string[] =>
  [...new Set([...earlier, ...currentVersions(state)])].slice(
    -PREVIOUS_VERSIONS_USED,
  )

export type RewriteRequestInput = {
  destinationIds: string[]
  /** Versions shown before this one, oldest first. */
  previous: string[]
  providers: SocialProvider[]
  state: ComposerState
}

/**
 * The `generate` call for "Rewrite": the current text rewritten (so values the
 * seller filled in stay and every `[NAME]` gap is kept), with the versions shown
 * so far to differ from. Two or more channels get one version each.
 */
export const rewriteRequestOf = (props: RewriteRequestInput) => {
  const text =
    props.state.text.trim() ||
    props.state.targets.find((target) => target.text.trim())?.text.trim() ||
    ""
  return {
    destinationIds: props.destinationIds,
    mode: "rewrite" as const,
    perNetwork: props.providers.length >= 2 ? true : undefined,
    previous: props.previous.length > 0 ? props.previous : undefined,
    providers: props.providers.length > 0 ? props.providers : undefined,
    text: text.slice(0, MAX_AI_INPUT_CHARS),
  }
}

const hasOwnFilesOrOptions = (target: ComposerTarget): boolean =>
  target.media !== null ||
  target.contentType !== null ||
  Object.keys(target.options).length > 0

/**
 * Replaces the post's words with the new versions: one per channel when the
 * AI returned them, else the single version everywhere. Everything else
 * (files, link, options, first comments, times) stays as it is.
 */
export const applyRewrite = (
  state: ComposerState,
  variants: readonly { provider: SocialProvider | null; text: string }[],
  providerOf: (destinationId: string) => SocialProvider | undefined,
): ComposerState => {
  const first = variants[0]?.text
  if (!first) {
    return state
  }
  const perChannel = variants.flatMap((variant) =>
    variant.provider
      ? [{ provider: variant.provider, text: variant.text }]
      : [],
  )
  if (perChannel.length > 0) {
    return {
      ...applyTextPerProvider(state, perChannel, providerOf),
      text: first,
    }
  }
  return {
    ...state,
    // `customised` also gates a destination's own files, options and content
    // type: it stays on only when one of those is set, and then its empty text
    // follows the shared one.
    targets: state.targets.map((target) => ({
      ...target,
      customised: target.customised && hasOwnFilesOrOptions(target),
      text: "",
    })),
    text: first,
  }
}

/** Puts the words of `before` back (shared text, and each destination's text and whether it has its own) and keeps everything else of `current`. */
export const restoreTexts = (
  current: ComposerState,
  before: ComposerState,
): ComposerState => ({
  ...current,
  targets: current.targets.map((target) => {
    const old = before.targets.find(
      (item) => item.destinationId === target.destinationId,
    )
    return old
      ? { ...target, customised: old.customised, text: old.text }
      : target
  }),
  text: before.text,
})

/** A finished AI file, as a file of the post. */
export const mediaOfJobFile = (file: {
  aiGenerated?: boolean
  id: string
  mimeType: string
  name: string
  url: string
}): ComposerMedia => ({
  aiGenerated: file.aiGenerated,
  id: file.id,
  kind: file.mimeType.startsWith("video/") ? "video" : "image",
  mimeType: file.mimeType,
  name: file.name,
  url: file.url,
})
