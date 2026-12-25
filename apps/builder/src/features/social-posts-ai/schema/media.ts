import {
  AI_MEDIA_CAROUSEL_MAX_SLIDES,
  AI_MEDIA_VIDEO_SCENE_MAX_CHARS,
  aiMediaJobKinds,
  aiMediaJobStatuses,
  voiceSkippedReasons,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { VOICE_ID_MAX_LENGTH } from "@chatbotx.io/utils/elevenlabs"
import {
  POST_AI_LIMIT_BOUNDS,
  VIDEO_MIN_SCENES,
} from "@chatbotx.io/utils/post-ai-limits"
import { postLanguageField } from "@chatbotx.io/utils/post-language"
import {
  CAROUSEL_MIN_SLIDES,
  postImageStyles,
} from "@chatbotx.io/utils/post-studio-catalog"
import { slideshowVideoAspects } from "@chatbotx.io/utils/post-video-format"
import {
  AI_VIDEO_RESOLUTIONS,
  SEEDANCE_MAX_REFERENCE_IMAGES,
} from "@chatbotx.io/utils/video-models"
import { z } from "zod"
import { MAX_AI_INPUT_CHARS } from "../lib/limits"
import { carouselSlideFields, MAX_KEY_LENGTH } from "./common"

const MAX_IMAGE_PROMPT_CHARS = 1000
const MAX_IMAGE_DIRECTION_CHARS = 300
const MAX_SCENE_URL_CHARS = 2048

const idempotencyKeyField = z
  .string()
  .trim()
  .min(1)
  .max(MAX_KEY_LENGTH)
  .optional()
  .describe(
    "Optional. Without it the same call (same credential, same request) within 10 minutes returns the job already made. Send a new key to get a new result. The same key with the same request returns that job whatever its status (a failed or canceled one too; send a new key to try again); with a different request it answers 422 `idempotencyKeyReused`.",
  )

const attachToSocialPostIdField = zodBigintIdAsString()
  .optional()
  .describe(
    "Optional. A draft post of this workspace to attach the finished file to, even if nobody has the post open when it finishes. An image is attached as the post's own files when it has none; a video is attached as the own file of each destination that takes video only. Nothing is attached to a post that is no longer a draft or that was edited meanwhile: the file stays in the Media Library.",
  )

const createImageMedia = z.strictObject({
  aspect: z
    .enum(["1:1", "4:5", "9:16"])
    .default("1:1")
    .describe("Shape of the image. Default `1:1`."),
  attachToSocialPostId: attachToSocialPostIdField,
  idempotencyKey: idempotencyKeyField,
  kind: z
    .literal("image")
    .describe(
      "`image` makes one image; `video` renders a slideshow; `carousel` draws one image per slide.",
    ),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(MAX_IMAGE_PROMPT_CHARS)
    .optional()
    .describe(
      "The whole description of the image, written by you: the AI does not write a prompt from the post `text` and the page profile. Omit to let the AI decide. Sent to the AI provider, which is the selected AI integration or AI Platform credits. A `style` is added to it. When `direction` is also sent, `prompt` wins and `direction` is ignored.",
    ),
  direction: z
    .string()
    .trim()
    .min(1)
    .max(MAX_IMAGE_DIRECTION_CHARS)
    .optional()
    .describe(
      "Extra hints for the image, for example `wooden background, bright light`. The AI still writes the prompt from the post `text` and the page profile and folds this in. Ignored when `prompt` is sent.",
    ),
  language: postLanguageField.describe(
    "Optional. The post's language, a BCP-47 code such as `ja`: the picture's description is written in it. Omit it for the page's language (else the language of `text`).",
  ),
  style: z
    .enum(postImageStyles)
    .optional()
    .describe(
      "The look to draw the image in: `studio` (clean backdrop, even light), `lifestyle` (in everyday use, natural light), `flatLay` (arranged on a surface, from above), `minimal` (one subject, plain background) or `seasonal` (the mood of the season). Omit to let the AI choose.",
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .describe("The post text the image is made for."),
})

/** Optional, instead of `mediaFileId`: a public picture the server imports for free before the job starts. */
const pictureUrlField = z
  .url()
  .max(MAX_SCENE_URL_CHARS)
  .optional()
  .describe(
    "Optional, instead of `mediaFileId`: a public image address (a product picture). The server downloads it for free through the same guarded importer posts use, before the job starts, and keeps it only as a temporary copy for this job: the copy is removed when the job ends (unless a post uses it). Never together with `mediaFileId`. One with neither is drawn by the AI, which is paid.",
  )

const notBothFileAndUrl = (row: { mediaFileId: string | null; url?: string }) =>
  !(row.url && row.mediaFileId)

const createVideoMedia = z.strictObject({
  attachToSocialPostId: attachToSocialPostIdField,
  idempotencyKey: idempotencyKeyField,
  kind: z
    .literal("video")
    .describe(
      "`video` renders a slideshow; `image` makes one image; `carousel` draws one image per slide.",
    ),
  scenes: z
    .array(
      z
        .strictObject({
          mediaFileId: zodBigintIdAsString()
            .nullable()
            .default(null)
            .describe(
              "A Media Library image of this workspace for the scene, or null to have the AI make one.",
            ),
          text: z
            .string()
            .trim()
            .min(1)
            .max(AI_MEDIA_VIDEO_SCENE_MAX_CHARS)
            .describe(
              `The sentence shown on the scene, up to ${AI_MEDIA_VIDEO_SCENE_MAX_CHARS} characters.`,
            ),
          url: pictureUrlField,
        })
        .refine(notBothFileAndUrl, {
          message: "Send `mediaFileId` or `url` for a scene, not both.",
          path: ["url"],
        }),
    )
    .min(VIDEO_MIN_SCENES)
    .max(POST_AI_LIMIT_BOUNDS.maxScenes.max)
    .describe(
      `${VIDEO_MIN_SCENES} up to the server's most, \`limits.maxScenes\` of \`getStatus\` (at most ${POST_AI_LIMIT_BOUNDS.maxScenes.max}), in order; more answers 422.`,
    ),
  voice: z
    .boolean()
    .default(false)
    .describe(
      "Read the sentences aloud. Needs an OpenAI or ElevenLabs integration; without one the video has no sound (`progress.voiceSkippedReason` says why).",
    ),
  voiceName: z
    .string()
    .trim()
    .min(1)
    .max(VOICE_ID_MAX_LENGTH)
    .optional()
    .describe(
      "The voice that reads this video: a voice of `getAiChoices` (task `voice`) for OpenAI, or a `voiceId` of `elevenlabs.listVoices`. Omit it to use the workspace's saved voice. A voice the provider that reads does not have answers 422.",
    ),
  aspect: z
    .enum(slideshowVideoAspects)
    .default("9:16")
    .describe(
      "Shape of the video: `9:16` vertical (default, 1080x1920), `1:1` square (1080x1080) or `4:5` Instagram feed (1080x1350).",
    ),
  captions: z
    .boolean()
    .default(true)
    .describe(
      "Show each sentence on the picture. With a voice-over it is on screen while that sentence is spoken. Default true.",
    ),
  transitions: z
    .boolean()
    .default(true)
    .describe(
      "Fade from one scene to the next instead of cutting. Default true.",
    ),
  language: postLanguageField.describe(
    "Optional. The post's language, a BCP-47 code such as `ja`: the pictures the AI draws for scenes without one are described in it. Omit it for the page's language.",
  ),
})

const createCarouselMedia = z.strictObject({
  idempotencyKey: idempotencyKeyField,
  kind: z
    .literal("carousel")
    .describe(
      "`carousel` draws one image per slide (1080x1350) from `slides`.",
    ),
  slides: z
    .array(
      z
        .strictObject({
          ...carouselSlideFields,
          mediaFileId: zodBigintIdAsString()
            .nullable()
            .default(null)
            .describe(
              "A Media Library image of this workspace for the slide's background, or null to have the AI make one.",
            ),
          url: pictureUrlField,
        })
        .refine(notBothFileAndUrl, {
          message: "Send `mediaFileId` or `url` for a slide, not both.",
          path: ["url"],
        }),
    )
    .min(CAROUSEL_MIN_SLIDES)
    .max(AI_MEDIA_CAROUSEL_MAX_SLIDES)
    .describe(
      `${CAROUSEL_MIN_SLIDES} to ${AI_MEDIA_CAROUSEL_MAX_SLIDES} slides, in order.`,
    ),
  language: postLanguageField.describe(
    "Optional. The post's language, a BCP-47 code such as `ja`: the backgrounds the AI draws for slides without one are described in it. Omit it for the page's language.",
  ),
})

const createAiVideoMedia = z
  .strictObject({
    aspect: z
      .string()
      .default("9:16")
      .describe(
        "The frame shape, one of `ai.aiVideo.model.ratios` of `getStatus` (default `9:16`). Ignored when `startMediaFileId` is sent: the picture sets the frame.",
      ),
    audio: z
      .boolean()
      .default(true)
      .describe("Let the provider add sound (`ai.aiVideo.model.audio`)."),
    confirmedCost: z
      .literal(true)
      .describe(
        "Must be `true`: the video is charged to the workspace's own video provider account (Seedance), longer videos cost more, and making it again is charged again. Send it only after the seller agreed.",
      ),
    idempotencyKey: idempotencyKeyField,
    kind: z
      .literal("aiVideo")
      .describe(
        "`aiVideo` asks the connected video provider (Seedance) to film a short video from `prompt` (and a first picture). Paid by the seller's provider account, takes minutes: poll `getMedia`. One at a time per workspace (409 `mediaJobInProgress`), at most `limits.aiVideosPerDay` a day (429 `aiVideoDailyLimit`), 409 `aiVideoNotConnected` without an account.",
      ),
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(MAX_AI_INPUT_CHARS)
      .describe(
        "The shot description. `writeVideoPrompt` writes one from the post text.",
      ),
    referenceImageUrls: z
      .array(z.url().max(MAX_SCENE_URL_CHARS))
      .max(SEEDANCE_MAX_REFERENCE_IMAGES)
      .optional()
      .describe(
        "Reference images by public address (product pictures): downloaded for free through the same guarded importer as `startImageUrl`, kept as temporary copies removed when the job ends. Counts with `referenceMediaFileIds` towards `ai.aiVideo.model.maxReferenceImages`. Never together with a start image.",
      ),
    referenceMediaFileIds: z
      .array(zodBigintIdAsString())
      .max(SEEDANCE_MAX_REFERENCE_IMAGES)
      .optional()
      .describe(
        "Reference-to-video: Media Library images of this workspace the video follows (the model may use up to `ai.aiVideo.model.maxReferenceImages`). Exclusive with `startMediaFileId` and `startImageUrl`: a video starts from one picture OR follows reference images, else 422 `videoOptionUnsupported`. No photos of real people's faces (the job fails `videoRealFaceRejected`). Each image must be 300 to 6000 px per side, width/height 0.4 to 2.5, under 30 MB.",
      ),
    resolution: z
      .enum(AI_VIDEO_RESOLUTIONS)
      .optional()
      .describe(
        "Output resolution, one of `ai.aiVideo.model.resolutions` of `getStatus` (default `ai.aiVideo.model.defaultResolution`, `720p`). A higher one costs more; another value answers 422 `videoOptionUnsupported`.",
      ),
    seconds: z
      .number()
      .int()
      .default(5)
      .describe(
        "Length in seconds (default 5), within `ai.aiVideo.model.minSeconds` to `maxSeconds` of `getStatus`; another value answers 422 `videoOptionUnsupported`.",
      ),
    startImageUrl: pictureUrlField.describe(
      "Optional, instead of `startMediaFileId`: a public image address (a product picture) to start from. The server downloads it for free through the same guarded importer posts use, before the job starts, and keeps it only as a temporary copy for this job (removed when the job ends). Never together with `startMediaFileId`.",
    ),
    startMediaFileId: zodBigintIdAsString()
      .nullable()
      .default(null)
      .describe(
        "A Media Library image of this workspace to start from (the first frame), or null. It must be 300 to 6000 pixels on each side, with width divided by height from 0.4 to 2.5, and under 30 MB, else the job fails with `videoStartImageInvalid`.",
      ),
    watermark: z
      .boolean()
      .optional()
      .describe(
        "Whether the provider stamps an `AI Generated` watermark on the video (default `ai.aiVideo.model.defaultWatermark`, false).",
      ),
  })
  .refine((request) => !(request.startImageUrl && request.startMediaFileId), {
    message: "Send `startMediaFileId` or `startImageUrl`, not both.",
    path: ["startImageUrl"],
  })

export const createMediaRequest = z.discriminatedUnion("kind", [
  createImageMedia,
  createVideoMedia,
  createCarouselMedia,
  createAiVideoMedia,
])

export const mediaJobIdFields = z.strictObject({
  id: zodBigintIdAsString().describe(
    "The media job id returned by `createMedia`.",
  ),
})

export const mediaJobResource = z.object({
  errorCode: z
    .string()
    .nullable()
    .describe(
      "Why the job failed (for example `workerUnavailable`), else null.",
    ),
  errorDetail: z
    .string()
    .nullable()
    .describe(
      "For a failed AI video whose provider error our codes do not name: the provider's own `code: message`, stripped of anything key-like and cut to 300 characters. For `contentRejected`: the provider's safety categories, comma separated, when it named any. Else null.",
    ),
  id: z.string(),
  kind: z.enum(aiMediaJobKinds),
  progress: z
    .object({
      done: z.number(),
      total: z.number(),
      voiceSkippedReason: z
        .enum(voiceSkippedReasons)
        .optional()
        .describe(
          "Set when a video was asked to have a voice-over but was made without sound: `voiceNotConnected` (no compatible speech provider), `voiceCreditsExhausted` (AI Platform ran out of credits), `voiceTextTooLong` (a sentence is longer than the model reads), `voiceKeyInvalid` (the key was rejected: connect it again), `voiceQuotaExceeded` (the ElevenLabs credits or daily limit are used up), `voiceNotFound` (the voice is no longer in the account), `voiceRateLimited` (ElevenLabs was busy), `voiceFailed` (any other failure).",
        ),
    })
    .describe("`done` of `total` scenes, slides or images finished."),
  resultFileIds: z
    .array(z.string())
    .describe(
      "Media Library file ids, in order. Filled when the status is `ready`.",
    ),
  resultFiles: z
    .array(
      z.object({
        aiGenerated: z
          .boolean()
          .describe(
            "True when the file contains AI content (an AI picture, an AI-drawn slide background or an AI voice-over); it is labelled so when it is shown.",
          ),
        id: z.string(),
        mimeType: z.string(),
        name: z.string(),
        url: z.string().describe("A fetchable address of the file."),
      }),
    )
    .describe(
      "The files of `resultFileIds` with their address, in the same order; a file deleted since is left out. Filled when the status is `ready`, so there is no second lookup.",
    ),
  status: z
    .enum(aiMediaJobStatuses)
    .describe(
      "`queued`, `running`, `ready`, `failed` or `canceled`. A job nobody is working on any more reads as `failed` with `workerUnavailable`.",
    ),
})

export const createMediaResource = z.object({
  id: z.string().describe("Read it with `getMedia`."),
})

// AI studio: ideas, openings, drafts, times, review, auto draft.
