import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import { AI_MEDIA_VIDEO_SCENE_MAX_CHARS } from "@chatbotx.io/database/partials"
import { VIDEO_MIN_SCENES } from "@chatbotx.io/utils/post-ai-limits"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  answerWithOneRetry,
  askForJson,
  block,
  cutAtWord,
  languageLine,
  POST_TEXT_LANGUAGE,
  PostStudioOutputError,
  profileBlock,
} from "./shared"

const MAX_OUTPUT_TOKENS = 700

const looseStoryboard = z.object({
  scenes: z.array(z.object({ text: z.string() })),
})

type StoryboardProps = {
  /** The most scenes: `postAiLimits().maxScenes`. */
  maxScenes: number
  model: LanguageModel
  postText: string
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
}

const buildStoryboardPrompt = (props: StoryboardProps): string =>
  [
    `Task: Turn the post in the POST_TEXT block into the scenes of a short vertical video. Write between ${VIDEO_MIN_SCENES} and ${props.maxScenes} scenes. Each scene is one short sentence of at most ${AI_MEDIA_VIDEO_SCENE_MAX_CHARS} characters that is shown on screen and read aloud.`,
    languageLine(props.language, POST_TEXT_LANGUAGE),
    "Say it the way a person talks: short everyday sentences in the page's voice, not pieces cut from the post. No emoji, hashtag, link or abbreviation, and write a price the way it is said aloud, with the same amount.",
    "Keep the order of the post: the first scene hooks the viewer, the last one says what to do next. Use only facts that are in the post; do not add a price, date or promotion.",
    `Reply with JSON: {"scenes":[{"text":"<sentence>"}]}`,
    "",
    [profileBlock(props.profile), block("POST_TEXT", props.postText)].join(
      "\n\n",
    ),
  ].join("\n")

const readScenes = async (props: StoryboardProps): Promise<string[]> => {
  const answer = looseStoryboard.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildStoryboardPrompt(props),
      schema: looseStoryboard,
      signal: props.signal,
    }),
  )
  return answer.success
    ? answer.data.scenes
        .map((scene) => scene.text.trim())
        .filter((text) => text !== "")
        .slice(0, props.maxScenes)
    : []
}

const isUsable = (scenes: readonly string[]): boolean =>
  scenes.length >= VIDEO_MIN_SCENES

const isClean = (scenes: readonly string[]): boolean =>
  scenes.every((text) => text.length <= AI_MEDIA_VIDEO_SCENE_MAX_CHARS)

/**
 * The scenes of a slideshow video from the post text: 3 up to `maxScenes`, each at most
 * 120 characters. A short or overlong answer is asked once more; a sentence
 * that is still too long is cut at a word (the limit is the code's, not the
 * model's). Throws `PostStudioOutputError` when there are still fewer than 3.
 */
export async function writeStoryboard(
  props: StoryboardProps,
): Promise<{ scenes: { text: string }[] }> {
  const best = await answerWithOneRetry({
    first: await readScenes(props),
    isClean,
    isUsable,
    read: () => readScenes(props),
    signal: props.signal,
  })
  if (!best) {
    throw new PostStudioOutputError("fewer than 3 scenes")
  }
  return {
    scenes: best.map((text) => ({
      text: cutAtWord(text, AI_MEDIA_VIDEO_SCENE_MAX_CHARS),
    })),
  }
}
