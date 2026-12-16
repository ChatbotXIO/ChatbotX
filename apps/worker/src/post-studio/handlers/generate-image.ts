import { postImageStyles } from "@chatbotx.io/utils/post-studio-catalog"
import { extension } from "mime-types"
import { z } from "zod"
import { drawPostImage } from "../draw-post-image"
import { generatedFileName } from "../generated-file-name"
import type { PostStudioHandler } from "../handlers"
import {
  type ClaimedAiMediaJob,
  runClaimedAiMediaJob,
} from "../run-claimed-media-job"
import { saveGeneratedLibraryFile } from "../save-library-file"

/** `AiMediaJob.input` of an image job (what `createMedia` stored). */
const imageJobInput = z.object({
  aspect: z.enum(["1:1", "4:5", "9:16"]),
  prompt: z.string().optional(),
  publishDestinationId: z.string().optional(),
  direction: z.string().optional(),
  language: z.string().optional(),
  style: z.enum(postImageStyles).optional(),
  text: z.string(),
})

/**
 * One AI picture, saved as a library file made by AI (`aiGenerated`), which is
 * the job's only result. The helper deletes it again when the job was canceled
 * or failed meanwhile and attaches it to the draft the job was made for.
 */
async function generateImageJob(claimed: ClaimedAiMediaJob): Promise<string[]> {
  const { fail, job, signal, track } = claimed
  const input = imageJobInput.parse(job.input)
  const drawn = await drawPostImage({
    aspect: input.aspect,
    prompt: input.prompt,
    publishDestinationId: input.publishDestinationId,
    signal,
    direction: input.direction,
    language: input.language,
    style: input.style,
    text: input.text,
    workspaceId: job.workspaceId,
  })
  if ("errorCode" in drawn) {
    await fail(drawn.errorCode, drawn.errorDetail)
    return []
  }
  const fileId = await saveGeneratedLibraryFile({
    aiGenerated: true,
    bytes: drawn.bytes,
    mimeType: drawn.mimeType,
    name: generatedFileName(
      input.text || input.prompt,
      "ai-image",
      extension(drawn.mimeType) || "png",
    ),
    signal,
    workspaceId: job.workspaceId,
  })
  track(fileId)
  return [fileId]
}

export const generateImageHandler: PostStudioHandler = (data) =>
  runClaimedAiMediaJob(data, generateImageJob)
