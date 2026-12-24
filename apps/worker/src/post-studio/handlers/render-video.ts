import {
  aiMediaJobService,
  mediaLibraryFileService,
} from "@chatbotx.io/business"
import { renderSceneFrame } from "@chatbotx.io/business/dynamic-image/post-frames"
import type { VoiceSkippedReason } from "@chatbotx.io/database/partials"
import { uploader } from "@chatbotx.io/filesystem"
import { slideshowVideoAspects } from "@chatbotx.io/utils/post-video-format"
import { extension } from "mime-types"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import { env } from "../../env"
import { logger } from "../../lib/logger"
import { drawPostImage } from "../draw-post-image"
import { generatedFileName } from "../generated-file-name"
import type { PostStudioHandler } from "../handlers"
import {
  ClaimLostError,
  type LoadedImage,
  loadLibraryImage,
  SCENE_IMAGE_INVALID,
} from "../library-image"
import {
  type ClaimedAiMediaJob,
  runClaimedAiMediaJob,
} from "../run-claimed-media-job"
import { saveGeneratedLibraryFile } from "../save-library-file"
import { VideoRenderError } from "../video/ffmpeg-args"
import { assertFfmpegAvailable, renderVideo } from "../video/render-video"
import {
  resolveSpeechModel,
  speakScene,
  VOICE_MIME_TYPE,
  VoiceFailure,
} from "../video/voice"

const VIDEO_MIME_TYPE = "video/mp4"

/** `AiMediaJob.input` of a slideshow video (what `createMedia` stored). */
const videoJobInput = z.object({
  scenes: z.array(
    z.object({ text: z.string(), mediaFileId: z.string().nullable() }),
  ),
  voice: z.boolean(),
  /** The speech fixed when the job was made (a voiced video only), `null` when nothing could read then. */
  speech: z
    .object({
      model: z.string(),
      provider: z.string(),
      platform: z
        .object({
          ownerId: z.string(),
          tenantId: z.string(),
          provider: z.literal("openai"),
          providerModelId: z.string(),
          free: z.boolean(),
        })
        .optional(),
      voice: z.string().optional(),
    })
    .nullable()
    .optional(),
  aspect: z.enum(slideshowVideoAspects),
  captions: z.boolean(),
  transitions: z.boolean(),
  /** The post's language: the pictures drawn for scenes without one are described in it, and the voice-over reads in it. */
  language: z.string().optional(),
})

type VoiceOvers = {
  /** One per scene, or `null` when the video is rendered without sound. */
  audios: Buffer[] | null
  /** The library files holding them, by scene position (what `resultFileIds` keeps while the job runs). */
  fileIds: string[]
  /** Why the video has no sound, when `audios` is `null` although a voice-over was asked for. */
  skippedReason?: VoiceSkippedReason
}

/**
 * Makes each scene's voice-over and saves it as a library file BEFORE the
 * render, writing the list of files so far with the progress. A run taken over
 * after a lost worker finds them in `resultFileIds` (by scene position) and
 * does not pay for the speech again. Residual window: the speech APIs take no
 * idempotency key, so a worker that dies in the seconds between a finished
 * speech call and its upload + progress write can make the takeover buy that
 * one scene again (earlier scenes are already kept). Any scene failing (or no provider to
 * read, or a scene too long for the model) gives the whole video no sound,
 * with the reason: a video is never half voiced.
 */
async function makeVoiceOvers(
  claimed: ClaimedAiMediaJob,
  texts: readonly string[],
  sceneImageFileIds: (string | null)[],
  speech: z.infer<typeof videoJobInput>["speech"],
  /** The post's language (BCP-47), when the seller chose one: the voice reads in it. */
  language: string | undefined,
): Promise<VoiceOvers> {
  const { attempt, job, signal, track } = claimed
  const resolved = await resolveSpeechModel(job.workspaceId, speech ?? null)
  if ("reason" in resolved) {
    return { audios: null, fileIds: [], skippedReason: resolved.reason }
  }
  const { speaker } = resolved
  const { maxChars } = speaker
  // Refused before anything is spoken (and paid for).
  if (maxChars !== null && texts.some((text) => text.length > maxChars)) {
    return { audios: null, fileIds: [], skippedReason: "voiceTextTooLong" }
  }
  const fileIds: string[] = []
  const audios: Buffer[] = []
  try {
    for (const [index, text] of texts.entries()) {
      signal.throwIfAborted()
      const kept = await reuseVoiceOver(
        job.workspaceId,
        job.resultFileIds[index],
      )
      let bytes = kept
      if (bytes) {
        track(job.resultFileIds[index])
        fileIds.push(job.resultFileIds[index])
      } else {
        const spoken = await speakScene({ language, signal, speaker, text })
        const id = await saveGeneratedLibraryFile({
          aiGenerated: true,
          bytes: spoken,
          mimeType: VOICE_MIME_TYPE,
          name: `voice-${index + 1}.mp3`,
          signal,
          workspaceId: job.workspaceId,
        })
        track(id)
        fileIds.push(id)
        bytes = spoken
      }
      audios.push(bytes)
      const written = await aiMediaJobService.setProgress({
        workspaceId: job.workspaceId,
        id: job.id,
        attempt,
        // `done` never goes back below what an earlier claim wrote.
        progress: {
          done: Math.max(index + 1, job.progress.done),
          total: texts.length,
          sceneImageFileIds,
        },
        // Scenes not reached yet keep the files an earlier claim made, so the
        // row always lists every voice-over that exists.
        resultFileIds: [...fileIds, ...job.resultFileIds.slice(index + 1)],
      })
      if (!written) {
        throw new ClaimLostError()
      }
    }
    return { audios, fileIds }
  } catch (err) {
    if (signal.aborted || err instanceof ClaimLostError) {
      throw err
    }
    logger.warn(
      { err: normalizeError(err), jobId: job.id },
      "Voice-over failed: rendering the video without sound",
    )
    // The files made so far stay tracked: the helper deletes what the result does not use.
    return {
      audios: null,
      fileIds: [],
      skippedReason: err instanceof VoiceFailure ? err.reason : "voiceFailed",
    }
  }
}

/** The bytes of a voice-over an earlier run of this job saved, or `undefined` when there is none to reuse. */
async function reuseVoiceOver(
  workspaceId: string,
  fileId: string | undefined,
): Promise<Buffer | undefined> {
  if (!fileId) {
    return
  }
  const file = await mediaLibraryFileService.findById({
    id: fileId,
    workspaceId,
  })
  return file ? await uploader.getObject(file.path) : undefined
}

async function renderVideoJob(claimed: ClaimedAiMediaJob): Promise<string[]> {
  const { attempt, fail, job, signal, track } = claimed
  const { workspaceId } = job
  const input = videoJobInput.parse(job.input)

  // Queued before the slideshow was turned off: nothing is paid for or rendered.
  if (!env.POST_STUDIO_SLIDESHOW_ENABLED) {
    await fail("videoUnsupportedOnServer")
    return []
  }
  try {
    await assertFfmpegAvailable(env.FFMPEG_PATH, signal)
  } catch (err) {
    if (err instanceof VideoRenderError) {
      await fail(err.code)
      return []
    }
    throw err
  }

  // The free work first, so an unusable picture fails the job before anything
  // is paid for: every library picture, then the scene pictures an earlier
  // claim already drew and saved, then the decode of each of them.
  const recorded = job.progress.sceneImageFileIds ?? []
  const sceneImageFileIds: (string | null)[] = input.scenes.map(() => null)
  const images: (LoadedImage | null)[] = []
  for (const [index, scene] of input.scenes.entries()) {
    if (scene.mediaFileId !== null) {
      const image = await loadLibraryImage(workspaceId, scene.mediaFileId)
      if (typeof image === "string") {
        await fail(image)
        return []
      }
      images.push(image)
      continue
    }
    const kept = recorded[index]
    const image = kept ? await loadLibraryImage(workspaceId, kept) : null
    if (kept && typeof image === "object" && image !== null) {
      sceneImageFileIds[index] = kept
      images.push(image)
    } else {
      images.push(null)
    }
  }
  // One picture at a time: each decode can take hundreds of MB.
  const frames: Buffer[] = []
  const wantsVoice = input.voice && !job.progress.voiceSkippedReason
  // The sentence shows only while it is spoken, so a voiced scene also needs
  // the picture without it.
  const plainFrames: Buffer[] = []
  const timedCaptions = input.captions && wantsVoice
  const frameOf = async (
    index: number,
    image: LoadedImage,
  ): Promise<boolean> => {
    try {
      const scene = { aspect: input.aspect, image: image.bytes }
      frames[index] = await renderSceneFrame({
        ...scene,
        caption: input.captions,
        text: input.scenes[index].text,
      })
      if (timedCaptions) {
        plainFrames[index] = await renderSceneFrame({
          ...scene,
          caption: false,
          text: "",
        })
      }
      return true
    } catch (err) {
      logger.warn(
        { err: normalizeError(err), jobId: job.id },
        "A scene picture could not be decoded",
      )
      await fail(SCENE_IMAGE_INVALID)
      return false
    }
  }
  for (const [index, image] of images.entries()) {
    if (image && !(await frameOf(index, image))) {
      return []
    }
  }
  // A scene with no picture gets an AI image (the same function the image job
  // uses), one paid call at a time. Each is saved as a library file at once and
  // recorded in the progress, so a claim that takes over does not pay again; the
  // helper deletes it when the result does not use it. It labels the video AI.
  for (const [index, image] of images.entries()) {
    if (image) {
      continue
    }
    signal.throwIfAborted()
    const drawn = await drawPostImage({
      aspect: input.aspect,
      language: input.language,
      signal,
      text: input.scenes[index].text,
      workspaceId,
    })
    if ("errorCode" in drawn) {
      await fail(drawn.errorCode, drawn.errorDetail)
      return []
    }
    const fileId = await saveGeneratedLibraryFile({
      aiGenerated: true,
      bytes: drawn.bytes,
      mimeType: drawn.mimeType,
      name: `scene-${index + 1}.${extension(drawn.mimeType) || "png"}`,
      signal,
      workspaceId,
    })
    track(fileId)
    sceneImageFileIds[index] = fileId
    if (
      !(await aiMediaJobService.setProgress({
        workspaceId: job.workspaceId,
        id: job.id,
        attempt,
        progress: { ...job.progress, sceneImageFileIds },
      }))
    ) {
      throw new ClaimLostError()
    }
    const drawnImage = { aiGenerated: true, bytes: drawn.bytes }
    images[index] = drawnImage
    if (!(await frameOf(index, drawnImage))) {
      return []
    }
  }

  const voice: VoiceOvers = wantsVoice
    ? await makeVoiceOvers(
        claimed,
        input.scenes.map((scene) => scene.text),
        sceneImageFileIds,
        input.speech,
        input.language,
      )
    : { audios: null, fileIds: [] }
  // A claim that takes over a job already skipped keeps the reason it recorded.
  const voiceSkippedReason = input.voice
    ? (voice.skippedReason ?? job.progress.voiceSkippedReason)
    : undefined
  const total = input.scenes.length
  const written = await aiMediaJobService.setProgress({
    workspaceId: job.workspaceId,
    id: job.id,
    attempt,
    progress: {
      done: total,
      total,
      sceneImageFileIds,
      ...(voiceSkippedReason ? { voiceSkippedReason } : {}),
    },
    resultFileIds: voice.fileIds,
  })
  if (!written) {
    return []
  }

  const { video } = await renderVideo({
    ffmpegPath: env.FFMPEG_PATH,
    aspect: input.aspect,
    scenes: input.scenes.map((scene, index) => ({
      audio: voice.audios?.[index] ?? null,
      frame: frames[index],
      plainFrame: plainFrames[index],
      text: scene.text,
    })),
    signal,
    transitions: input.transitions,
  }).catch(async (err: unknown) => {
    if (err instanceof VideoRenderError && !signal.aborted) {
      logger.error({ err: normalizeError(err), jobId: job.id }, "Render failed")
      await fail(err.code)
      return { video: null }
    }
    throw err
  })
  if (!video) {
    return []
  }
  const videoId = await saveGeneratedLibraryFile({
    // A scene picture that is an AI image, or an AI voice-over, labels the video.
    aiGenerated:
      voice.audios !== null || images.some((image) => image?.aiGenerated),
    bytes: video,
    mimeType: VIDEO_MIME_TYPE,
    name: generatedFileName(input.scenes[0]?.text, "video", "mp4"),
    signal,
    workspaceId,
  })
  track(videoId)
  return [videoId]
}

export const renderVideoHandler: PostStudioHandler = (data) =>
  runClaimedAiMediaJob(data, renderVideoJob)
