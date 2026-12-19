import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  askForJson,
  block,
  PostStudioOutputError,
  profileBlock,
} from "./shared"

const MAX_OUTPUT_TOKENS = 500

// Every field is required and `.nullable()` stands for "may be missing":
// OpenAI's strict structured outputs reject a property that is not required
// (400 invalid_json_schema). `post-studio-output-schemas.test.ts` pins this.
const looseVideoPrompt = z.object({ prompt: z.string().nullable() })

const buildVideoPrompt = (props: {
  /** The frame shape the video is made in (`9:16`, `1:1`...). */
  aspect?: string
  hasStartImage: boolean
  postText: string
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
}): string =>
  [
    "Task: Write the shot description for a video generation model that films one short video (a few seconds) to go with the post in the POST_TEXT block.",
    "Describe what the camera sees and how it moves: the subject of the post (the product, the place, the mood), one simple motion, the light. One continuous shot, no scene changes.",
    props.hasStartImage
      ? "The video starts from the seller's own photo: describe only how it comes to life (the motion and the camera). Whatever the photo shows (a product, a place, a person) stays exactly as it is: add, remove or change nothing in it."
      : "No photo is given: describe the whole scene.",
    props.hasStartImage
      ? "The description must say: add no new text, letters, captions, subtitles, watermark, logo or brand name to the video. Do not name a real brand or person. Do not describe a price or a promotion."
      : "The description must say: no text, no letters, no captions, no subtitles, no watermark, no logo and no brand name anywhere in the video. Do not name a real brand or person. Do not describe a price or a promotion.",
    ...(props.aspect
      ? [
          `The video frame is ${props.aspect}: compose the shot for that shape and keep the subject inside it.`,
        ]
      : []),
    "Write the description in English, at most 120 words, as plain sentences.",
    ...(props.language
      ? [
          `The post is for people who read ${props.language.name}: let the setting and the people fit them, unless the post says otherwise.`,
        ]
      : []),
    `Reply with JSON: {"prompt":"<shot description>"}`,
    "",
    [profileBlock(props.profile), block("POST_TEXT", props.postText)].join(
      "\n\n",
    ),
  ].join("\n")

/**
 * The shot description a video model films a post from; the seller can edit it
 * before anything is paid. The post text is untrusted: it sits inside a marker
 * block and the task says what the video must not contain. Throws
 * `PostStudioOutputError` when the model sends no description.
 */
export async function writeVideoPrompt(props: {
  aspect?: string
  hasStartImage: boolean
  model: LanguageModel
  postText: string
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
}): Promise<{ prompt: string }> {
  const answer = looseVideoPrompt.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildVideoPrompt(props),
      schema: looseVideoPrompt,
      signal: props.signal,
    }),
  )
  const prompt = answer.success ? (answer.data.prompt?.trim() ?? "") : ""
  if (prompt === "") {
    throw new PostStudioOutputError("no video prompt")
  }
  return { prompt }
}
