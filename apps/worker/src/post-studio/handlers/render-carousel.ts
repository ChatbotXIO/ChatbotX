import { aiMediaJobService, mediaLibraryService } from "@chatbotx.io/business"
import { renderSlide } from "@chatbotx.io/business/dynamic-image/post-frames"
import type { AiMediaJobProgress } from "@chatbotx.io/database/partials"
import { extension } from "mime-types"
import sharp from "sharp"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import { encodeChannelSafeImage } from "../../heavy/handlers/channel-safe-image"
import { logger } from "../../lib/logger"
import { drawPostImage } from "../draw-post-image"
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

/**
 * A finished slide is saved as JPEG: an Instagram carousel publishes JPEG only
 * (`instagramImage` in `post-publishing-rules.ts`), and the library keeps a
 * PNG under 1 MB as PNG, so the slide must leave here as JPEG.
 */
const SLIDE_MIME_TYPE = "image/jpeg"
/** The shape of a slide (see `renderSlide`): the AI draws its background this shape too. */
const SLIDE_ASPECT = "4:5"

/** `AiMediaJob.input` of a carousel (what `createMedia` stored). */
const carouselJobInput = z.object({
  slides: z.array(
    z.object({
      body: z.string().nullable(),
      headline: z.string(),
      mediaFileId: z.string().nullable(),
    }),
  ),
  /** The post's language: the backgrounds drawn for slides without one are described in it. */
  language: z.string().optional(),
})

type Slide = z.output<typeof carouselJobInput>["slides"][number]

/** The text an image prompt is written from when a slide has no picture. */
const textOfSlide = (slide: Slide): string =>
  [slide.headline, slide.body].filter(Boolean).join(". ")

/** A slide's picture, drawn and encoded, ready to save. */
type DrawnSlide = { aiGenerated: boolean; jpeg: Buffer }

/**
 * Draws one slide over its background and encodes it as JPEG (any
 * transparency flattened onto white). `null` (after failing the job) when the
 * picture cannot be decoded.
 */
async function drawSlide(props: {
  background: LoadedImage
  claimed: ClaimedAiMediaJob
  index: number
  slide: Slide
  total: number
}): Promise<DrawnSlide | null> {
  try {
    const png = await renderSlide({
      image: props.background.bytes,
      index: props.index,
      slide: props.slide,
      total: props.total,
    })
    // Not transparent: always JPEG.
    const { buffer } = await encodeChannelSafeImage(
      sharp(png).flatten({ background: "#ffffff" }),
      false,
    )
    return { aiGenerated: props.background.aiGenerated, jpeg: buffer }
  } catch (err) {
    logger.warn(
      { err: normalizeError(err), jobId: props.claimed.job.id },
      "A slide picture could not be decoded",
    )
    await props.claimed.fail(SCENE_IMAGE_INVALID)
    return null
  }
}

/**
 * A new AI picture for a slide that has none, saved as a library file at once
 * and recorded in the progress by slide position, so a claim that takes over
 * does not pay again. The `errorCode` when it cannot be drawn.
 */
async function drawBackground(props: {
  claimed: ClaimedAiMediaJob
  drawn: (string | null)[]
  index: number
  language: string | undefined
  progress: AiMediaJobProgress
  slide: Slide
}): Promise<LoadedImage | string> {
  const { claimed, drawn, index, slide } = props
  const { attempt, job, signal, track } = claimed
  const result = await drawPostImage({
    aspect: SLIDE_ASPECT,
    language: props.language,
    signal,
    text: textOfSlide(slide),
    workspaceId: job.workspaceId,
  })
  if ("errorCode" in result) {
    return result.errorCode
  }
  const fileId = await saveGeneratedLibraryFile({
    aiGenerated: true,
    bytes: result.bytes,
    mimeType: result.mimeType,
    name: `slide-background-${index + 1}.${extension(result.mimeType) || "png"}`,
    signal,
    workspaceId: job.workspaceId,
  })
  track(fileId)
  drawn[index] = fileId
  const written = await aiMediaJobService.setProgress({
    workspaceId: job.workspaceId,
    attempt,
    id: job.id,
    progress: { ...props.progress, sceneImageFileIds: drawn },
  })
  if (!written) {
    throw new ClaimLostError()
  }
  return { aiGenerated: true, bytes: result.bytes }
}

async function renderCarouselJob(
  claimed: ClaimedAiMediaJob,
): Promise<string[]> {
  const { attempt, fail, job, signal, track } = claimed
  const { workspaceId } = job
  const { language, slides } = carouselJobInput.parse(job.input)
  const total = slides.length

  // Slides an earlier claim finished are kept (one lookup for all of them).
  const keptIds = job.resultFileIds.slice(0, total)
  const found = new Set(
    keptIds.length === 0
      ? []
      : (
          await mediaLibraryService.findFiles({ ids: keptIds, workspaceId })
        ).map((file) => file.id),
  )
  const kept = slides.map((_, index) =>
    found.has(job.resultFileIds[index] ?? "") ? job.resultFileIds[index] : null,
  )
  const drawn: (string | null)[] = slides.map(
    (_, index) => job.progress.sceneImageFileIds?.[index] ?? null,
  )

  // The free work first, so an unusable picture fails the job before anything
  // is paid for: every library picture (and the AI picture an earlier claim
  // already drew), loaded and drawn into its slide, one at a time (each
  // decode can take hundreds of MB).
  const ready: (DrawnSlide | null)[] = slides.map(() => null)
  for (const [index, slide] of slides.entries()) {
    const fileId = slide.mediaFileId ?? drawn[index]
    if (kept[index] || !fileId) {
      continue
    }
    const background = await loadLibraryImage(workspaceId, fileId)
    if (typeof background === "string") {
      if (slide.mediaFileId) {
        await fail(background)
        return []
      }
      continue // a recorded picture that is gone is drawn again below
    }
    const slideDrawn = await drawSlide({
      background,
      claimed,
      index,
      slide,
      total,
    })
    if (!slideDrawn) {
      return []
    }
    ready[index] = slideDrawn
  }

  // A slide counts as done once it is drawn (the paid pictures take minutes),
  // and `done` never goes back, whatever an earlier claim wrote.
  let done = 0
  const progressNow = (): AiMediaJobProgress => {
    done = Math.max(
      done,
      slides.filter((_, index) => kept[index] || ready[index]).length,
    )
    return { done, sceneImageFileIds: drawn, total }
  }
  // Then the paid work, one picture at a time.
  for (const [index, slide] of slides.entries()) {
    if (kept[index] || ready[index]) {
      continue
    }
    signal.throwIfAborted()
    const background = await drawBackground({
      claimed,
      drawn,
      index,
      language,
      progress: progressNow(),
      slide,
    })
    if (typeof background === "string") {
      await fail(background)
      return []
    }
    const slideDrawn = await drawSlide({
      background,
      claimed,
      index,
      slide,
      total,
    })
    if (!slideDrawn) {
      return []
    }
    ready[index] = slideDrawn
    if (
      !(await aiMediaJobService.setProgress({
        workspaceId: job.workspaceId,
        attempt,
        id: job.id,
        progress: progressNow(),
      }))
    ) {
      throw new ClaimLostError()
    }
  }

  const fileIds: string[] = []
  for (const [index, slideDrawn] of ready.entries()) {
    signal.throwIfAborted()
    const keptId = kept[index]
    if (keptId) {
      track(keptId)
      fileIds.push(keptId)
    } else if (slideDrawn) {
      const fileId = await saveGeneratedLibraryFile({
        // The label follows the background: text over a real photo is not AI content.
        aiGenerated: slideDrawn.aiGenerated,
        bytes: slideDrawn.jpeg,
        mimeType: SLIDE_MIME_TYPE,
        name: `slide-${index + 1}.jpg`,
        signal,
        workspaceId,
      })
      track(fileId)
      fileIds.push(fileId)
    }
    const written = await aiMediaJobService.setProgress({
      workspaceId: job.workspaceId,
      attempt,
      id: job.id,
      progress: progressNow(),
      // Slides not reached yet keep the files an earlier claim made.
      resultFileIds: [...fileIds, ...job.resultFileIds.slice(index + 1)],
    })
    if (!written) {
      throw new ClaimLostError()
    }
  }
  return fileIds
}

export const renderCarouselHandler: PostStudioHandler = (data) =>
  runClaimedAiMediaJob(data, renderCarouselJob)
