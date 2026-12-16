import { AI_MEDIA_VIDEO_SCENE_MAX_CHARS } from "@chatbotx.io/database/partials"
import { VIDEO_MIN_SCENES } from "@chatbotx.io/utils/post-ai-limits"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"

/**
 * One scene of the slideshow: a sentence and its picture. The picture is a
 * library file (`id`) or a product image known by its address (`id: null`),
 * which the server imports for free before the job starts. `null`: the AI
 * draws one, which is paid.
 */
export type VideoScene = { file: ComposerMedia | null; text: string }

/**
 * The fewest scenes and the longest sentence. The most scenes is the server's
 * (`getStatus` `limits.maxScenes`): every function that needs it takes it.
 */
export const VIDEO_SCENE_LIMITS = {
  maxChars: AI_MEDIA_VIDEO_SCENE_MAX_CHARS,
  min: VIDEO_MIN_SCENES,
} as const

const CLAUSE_BREAK = /(?<=[,;:])\s+/u
const SENTENCE_BREAK = /(?<=[.!?…])\s+|\n+/u
/** A piece with none is an emoji or a rule between paragraphs: nothing to show or read aloud. */
const HAS_WORDS = /[\p{L}\p{N}]/u
/** A link or a hashtag is for reading in a post: a voice would spell it out. */
const NOT_SPOKEN = /https?:\/\/\S+|#[\p{L}\p{N}_]+/gu

/** The last comma, semicolon or colon that ends a clause (not the one of `35,000`). */
const LAST_CLAUSE_END = /[,;:](?=\s[^,;:]*$)/u

/**
 * Cuts a sentence that is too long for a scene where a voice would pause: after
 * the last whole clause that fits, when that keeps at least half of the room;
 * else at the last word that fits, never in half a word.
 */
const cutToScene = (text: string): string => {
  if (text.length <= AI_MEDIA_VIDEO_SCENE_MAX_CHARS) {
    return text
  }
  const head = text.slice(0, AI_MEDIA_VIDEO_SCENE_MAX_CHARS)
  const clauseEnd = head.search(LAST_CLAUSE_END)
  if (clauseEnd >= AI_MEDIA_VIDEO_SCENE_MAX_CHARS / 2) {
    return head.slice(0, clauseEnd)
  }
  const lastSpace = head.lastIndexOf(" ")
  return (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()
}

/**
 * Scenes made from the post's own words, for when no suggestion came from the
 * AI: one per sentence (3 to 6, each within the limit). A post with fewer than
 * three sentences is cut at commas, and then padded by repeating the last
 * line, so the seller always has a valid list to edit. Links and hashtags are
 * left out. No model is called.
 */
export const scenesFromText = (
  text: string,
  maxScenes: number,
  media: readonly ComposerMedia[] = [],
): VideoScene[] => {
  const pieces = (source: string, pattern: RegExp) =>
    source
      .split(pattern)
      .map((piece) => piece.trim())
      .filter((piece) => HAS_WORDS.test(piece))
  const spoken = text.replace(NOT_SPOKEN, "")
  let lines = pieces(spoken, SENTENCE_BREAK)
  if (lines.length < VIDEO_MIN_SCENES) {
    lines = lines.flatMap((line) => pieces(line, CLAUSE_BREAK))
  }
  const base = lines.slice(0, maxScenes).map(cutToScene)
  const last = base.at(-1) ?? ""
  while (base.length < VIDEO_MIN_SCENES) {
    base.push(last)
  }
  return withPictures(
    base.map((line) => ({ file: null, text: line })),
    media,
  )
}

/**
 * The pictures a scene may start with, best first: the post's library images,
 * then images known only by address (a product's), each once. Videos are not
 * a scene's picture.
 */
export const scenePictures = (
  media: readonly ComposerMedia[],
): ComposerMedia[] => {
  const seen = new Set<string>()
  const images = media.filter((file) => {
    const key = file.id ?? file.url
    if (file.kind !== "image" || seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
  return [
    ...images.filter((file) => file.id !== null),
    ...images.filter((file) => file.id === null),
  ]
}

/**
 * Gives every scene a picture of the post when it has any (round and round),
 * so a video of a post with photos draws nothing by default: a drawn picture
 * is a paid call and only the seller's press should start one.
 */
const withPictures = (
  scenes: VideoScene[],
  media: readonly ComposerMedia[],
): VideoScene[] => {
  const pictures = scenePictures(media)
  return pictures.length === 0
    ? scenes
    : scenes.map((scene, index) => ({
        ...scene,
        file: pictures[index % pictures.length] ?? null,
      }))
}

/** The scenes the AI suggested, as editable scenes. */
export const scenesOfSuggestion = (
  scenes: readonly { text: string }[],
  media: readonly ComposerMedia[] = [],
): VideoScene[] =>
  withPictures(
    scenes.map((scene) => ({ file: null, text: scene.text })),
    media,
  )

/** What `createMedia` takes: a library file by id, a product image by `url` (imported for free), else nothing (drawn). */
export const sceneRequestOf = (scenes: readonly VideoScene[]) =>
  scenes.map((scene) => ({
    mediaFileId: scene.file?.id ?? null,
    text: scene.text.trim(),
    ...(scene.file && scene.file.id === null ? { url: scene.file.url } : {}),
  }))

/** Whether the list can be sent: 3 up to `maxScenes` scenes, each a sentence within the limit. */
export const areScenesValid = (
  scenes: readonly VideoScene[],
  maxScenes: number,
): boolean =>
  scenes.length >= VIDEO_MIN_SCENES &&
  scenes.length <= maxScenes &&
  scenes.every(
    (scene) =>
      scene.text.trim() !== "" &&
      scene.text.trim().length <= AI_MEDIA_VIDEO_SCENE_MAX_CHARS,
  )
