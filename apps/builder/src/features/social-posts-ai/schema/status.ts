import {
  pageProfileStatuses,
  postAiTasks,
} from "@chatbotx.io/database/partials"
import { VOICE_ID_MAX_LENGTH } from "@chatbotx.io/utils/elevenlabs"
import {
  AI_VIDEO_REASON_CODES,
  AI_VIDEO_RESOLUTIONS,
} from "@chatbotx.io/utils/video-models"
import { z } from "zod"
import { MAX_KEY_LENGTH } from "./common"

export const getStatusFields = z.strictObject({})

const postAiTaskField = z
  .enum(postAiTasks)
  .describe(
    "The job: `write` (post text), `image` (AI pictures), `voice` (the voice-over of a slideshow video) or `video` (AI-shot video, by Seedance).",
  )

const aiOptionList = z.array(z.object({ label: z.string(), value: z.string() }))

const aiChoiceView = z.object({
  integrationId: z
    .string()
    .describe(
      "A connected provider name (`openai`, `gemini`...) or the id of an OpenAI-compatible integration. Send it back to `updateAiChoices`.",
    ),
  label: z.string().describe("The provider's name, such as `OpenAI`."),
  model: z.string(),
  modelLabel: z.string(),
  resolution: z
    .string()
    .nullable()
    .describe(
      "The `video` task only: the output resolution (`480p`, `720p` or `1080p`) new AI videos use unless `createMedia` sends another; null for the other jobs.",
    ),
  voice: z
    .string()
    .nullable()
    .describe(
      "Set for the `voice` task only: an OpenAI voice name, or an ElevenLabs `voiceId`.",
    ),
  voiceName: z
    .string()
    .nullable()
    .describe(
      "The name of the ElevenLabs voice when `voice` is an id; null for an OpenAI voice.",
    ),
  watermark: z
    .boolean()
    .nullable()
    .describe(
      "The `video` task only: whether the provider stamps its `AI Generated` watermark by default; null for the other jobs.",
    ),
})

const aiTaskState = z.object({
  current: aiChoiceView
    .nullable()
    .describe(
      "What the job uses now, or null when nothing connected can do it.",
    ),
  options: z
    .array(
      z.object({
        integrationId: z.string(),
        label: z.string(),
        models: z.array(
          z.object({
            label: z.string(),
            value: z.string(),
            voices: z.array(z.string()).optional(),
            creditsPerCall: z.number().optional(),
          }),
        ),
        voices: aiOptionList
          .optional()
          .describe("The `voice` task only: the voices to choose from."),
      }),
    )
    .describe(
      "What it can be changed to: only integrations that are connected and can do the job, each with its models.",
    ),
  replaced: aiChoiceView
    .nullable()
    .describe(
      "The choice the seller saved when its integration is no longer connected or enabled: `current` is the default that replaced it.",
    ),
  source: z
    .enum(["saved", "default", "override"])
    .nullable()
    .describe(
      "`saved` is the workspace's choice; `default` is what the server picks until one is saved (the first connected BYOK provider for `write`).",
    ),
})

export const getAiChoicesFields = z.strictObject({})

export const getAiChoicesResource = z.object({
  image: aiTaskState,
  video: aiTaskState,
  voice: aiTaskState,
  write: aiTaskState,
})

export const updateAiChoicesFields = z.strictObject({
  integrationId: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .describe(
      "An integration from `getAiChoices` `options[].integrationId` for that task.",
    ),
  model: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .describe(
      "For aiPlatform choose @default or a listed model ID. Other providers take one of the integration's `models[].value` (an OpenAI-compatible integration takes any model id it serves).",
    ),
  onlyIfUnset: z
    .boolean()
    .optional()
    .describe(
      "Save only while this job has no saved choice (it never overwrites one). The app uses it to move the choice an older version kept in the browser.",
    ),
  resolution: z
    .enum(AI_VIDEO_RESOLUTIONS)
    .optional()
    .describe(
      "The `video` task only: the default output resolution of new AI videos, one the model makes (`ai.aiVideo.model.resolutions` of `getStatus`; 422 otherwise, also when only the model changes). Omit it for `720p`. A higher one costs more.",
    ),
  task: postAiTaskField,
  voice: z
    .string()
    .trim()
    .min(1)
    .max(VOICE_ID_MAX_LENGTH)
    .optional()
    .describe(
      "The `voice` task only. For `openai`, one of `options[].voices` (omit it to keep `alloy`); for `elevenlabs`, a `voiceId` of `elevenlabs.listVoices` (required, anything else answers 422).",
    ),
  watermark: z
    .boolean()
    .optional()
    .describe(
      "The `video` task only: whether the provider stamps an `AI Generated` watermark on new AI videos by default. Omit it for no watermark.",
    ),
})

export const updateAiChoicesResource = z.object({
  saved: z
    .boolean()
    .describe(
      "False only with `onlyIfUnset` when the job already had a saved choice.",
    ),
})

const aiInUse = z
  .object({
    creditsPerCall: z.number().optional(),
    integrationId: z.string(),
    model: z.string(),
    replaced: z
      .boolean()
      .describe("The saved choice is gone, so the default is used."),
    source: z.enum(["saved", "default", "override"]),
    voice: z.string().nullable(),
    voiceName: z
      .string()
      .nullable()
      .describe(
        "The name of the ElevenLabs voice when `voice` is an id; null for an OpenAI voice.",
      ),
  })
  .nullable()

export const getStatusResource = z.object({
  ai: z.object({
    aiVideo: z
      .object({
        canMake: z
          .boolean()
          .describe("`createMedia` with `kind: aiVideo` can be called now."),
        connected: z
          .boolean()
          .describe("A video provider account (Seedance) is connected."),
        model: z
          .object({
            acceptsRealFaces: z.boolean(),
            audio: z.boolean(),
            defaultResolution: z
              .enum(AI_VIDEO_RESOLUTIONS)
              .describe(
                "The resolution used when `createMedia` sends none (the BytePlus default).",
              ),
            defaultWatermark: z
              .boolean()
              .describe("The `watermark` used when `createMedia` sends none."),
            watermark: z
              .boolean()
              .describe(
                "Whether this model can stamp a watermark; when false `watermark` is ignored.",
              ),
            id: z.string(),
            maxReferenceImages: z
              .number()
              .int()
              .describe(
                "Most reference images (`referenceMediaFileIds` plus `referenceImageUrls`) of one video on this model.",
              ),
            maxSeconds: z.number().int(),
            minSeconds: z.number().int(),
            ratios: z.array(z.string()),
            resolutions: z
              .array(z.enum(AI_VIDEO_RESOLUTIONS))
              .describe("The resolutions this model makes."),
            secondsChoices: z
              .array(z.number().int())
              .describe("The lengths the app offers for this model."),
          })
          .nullable()
          .describe("What the connected model allows; null when none is."),
        reason: z
          .string()
          .nullable()
          .describe("Why `canMake` is false, in English, or null."),
        reasonCode: z
          .enum(AI_VIDEO_REASON_CODES)
          .nullable()
          .describe(
            "The same reason as a code: `notConnected` (no Seedance account, or its model is unknown), `off` (the server turned AI video off) or `unavailable` (this server cannot make it yet). Null when `canMake` is true.",
          ),
      })
      .describe(
        "AI-made video through the seller's own provider account. Separate from `canMakeVideo`.",
      ),
    canDrawImages: z
      .boolean()
      .describe(
        "An AI that can create images (OpenAI, Gemini or Muse) is connected.",
      ),
    canMakeVideo: z
      .boolean()
      .describe(
        'This server can assemble a video from images and text (`createMedia` `kind: "video"`). False unless the operator turned it on.',
      ),
    canSearchWeb: z
      .boolean()
      .describe(
        "`research` works: OpenAI, Claude or Gemini is connected. It searches when the AI that writes cannot.",
      ),
    canSpeak: z
      .boolean()
      .describe(
        "An AI that reads text aloud is connected, so a video can have a voice-over.",
      ),
    canWrite: z.boolean().describe("An AI that writes text is connected."),
    connected: z
      .boolean()
      .describe("At least one AI integration is connected."),
  }),
  aiInUse: z
    .object({
      image: aiInUse,
      video: aiInUse,
      voice: aiInUse,
      write: aiInUse,
    })
    .describe(
      "The AI each job uses right now (null when nothing connected can do it). `getAiChoices` has the names and what it can be changed to.",
    ),
  destinations: z
    .array(
      z.object({
        channel: z.string(),
        id: z.string().describe("Send it in `destinations`."),
        name: z.string(),
        problem: z
          .string()
          .nullable()
          .describe("Why it cannot publish, or null when it is ready."),
        ready: z.boolean(),
      }),
    )
    .describe("Every connected page or account to post to."),
  limits: z
    .object({
      aiVideosPerDay: z
        .number()
        .int()
        .describe(
          "AI videos one workspace may start per day, counted from midnight in the workspace time zone (429 `aiVideoDailyLimit`). 0 turns AI video off.",
        ),
      maxScenes: z
        .number()
        .int()
        .describe("Most scenes in a slideshow video (`createMedia`)."),
      maxVideoSeconds: z.number().int().describe("Longest video, in seconds."),
      perDay: z
        .number()
        .int()
        .describe(
          "AI calls one workspace may make per day (429 `aiDailyLimitReached`).",
        ),
      perMinute: z
        .number()
        .int()
        .describe(
          "AI calls one workspace may make per minute (429 `aiRateLimited`).",
        ),
    })
    .describe(
      "What this server allows, set by its operator. Plan around them instead of waiting for a 422 or 429.",
    ),
  nextSteps: z
    .array(
      z.object({
        procedure: z.string().optional(),
        text: z.string(),
        url: z
          .string()
          .optional()
          .describe("The page in the app that does it, such as Settings."),
      }),
    )
    .describe("What to do next, in order. The last one says when it is ready."),
  pageLanguages: z
    .array(z.string())
    .describe(
      "The languages the posts of the ready pages use, as names, most used first (at most 5; empty until a page is read). Pass one as `language` (a BCP-47 code such as `th`) to write a post for another country; omit `language` for the page's own.",
    ),
  pageProfile: z
    .enum(pageProfileStatuses)
    .describe(
      "`notRead`: the page was never read and nobody edited its profile (it is read when an AI action that uses it runs or when you call `rebuildPageProfile`; this call never starts a read). `building`: a read is running or its first result is awaited. `thin`: the page has little to learn from. `failed`: the first read failed, call `rebuildPageProfile`. `ready`: the AI knows the page.",
    ),
})
