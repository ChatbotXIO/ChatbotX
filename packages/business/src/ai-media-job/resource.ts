import {
  AI_MEDIA_JOB_WORKER_UNAVAILABLE,
  isAiMediaJobAbandoned,
} from "@chatbotx.io/database/partials"
import type { AiMediaJobModel } from "@chatbotx.io/database/types"
import { mediaLibraryService } from "../media-library/service"
import type {
  AiMediaJobResource,
  CreateMediaJobProps,
  MediaJobRequest,
} from "./types"

const toResource = (
  job: AiMediaJobModel,
  now: Date,
): Omit<AiMediaJobResource, "resultFiles"> => {
  const abandoned = isAiMediaJobAbandoned(job, now)
  return {
    id: job.id,
    kind: job.kind,
    status: abandoned ? "failed" : job.status,
    progress: job.progress,
    // Only a finished job's list is the result: while it runs the list holds
    // the files made on the way (a scene's voice-over), which are not the caller's.
    resultFileIds:
      !abandoned && job.status === "ready" ? job.resultFileIds : [],
    errorCode: abandoned ? AI_MEDIA_JOB_WORKER_UNAVAILABLE : job.errorCode,
    errorDetail: abandoned ? null : (job.progress.errorDetail ?? null),
  }
}

/** The job as the caller reads it, with the files of a finished job in ONE workspace-scoped lookup. */
export const describeJob = async (
  job: AiMediaJobModel,
): Promise<AiMediaJobResource> => {
  const resource = toResource(job, new Date())
  if (resource.resultFileIds.length === 0) {
    return { ...resource, resultFiles: [] }
  }
  const files = await mediaLibraryService.findFiles({
    ids: resource.resultFileIds,
    workspaceId: job.workspaceId,
  })
  const byId = new Map(files.map((file) => [file.id, file]))
  return {
    ...resource,
    resultFiles: resource.resultFileIds.flatMap((id) => {
      const file = byId.get(id)
      return file
        ? [
            {
              aiGenerated: file.aiGenerated,
              id,
              mimeType: file.mimeType,
              name: file.name,
              url: file.url,
            },
          ]
        : []
    }),
  }
}

/** The units a job reports progress in: scenes, slides, or the one image. */
export const totalOf = (props: CreateMediaJobProps): number => {
  switch (props.kind) {
    case "video":
      return props.scenes.length
    case "carousel":
      return props.slides.length
    default:
      return 1
  }
}

/**
 * The paid AI calls the job will make, each one AI call of the day: an image
 * is one picture; a scene or slide with no library file and no `url` is one
 * picture; a voiced video adds one speech call per scene; an AI video makes
 * none here (it has its own daily limit).
 */
export const aiCallsOf = (props: CreateMediaJobProps): number => {
  const drawn = (
    items: readonly { mediaFileId: string | null; url?: string }[],
  ) => items.filter((item) => !(item.mediaFileId || item.url)).length
  switch (props.kind) {
    case "image":
      return 1
    case "video":
      return drawn(props.scenes) + (props.voice ? props.scenes.length : 0)
    case "carousel":
      return drawn(props.slides)
    default:
      return 0
  }
}

export const requestOf = (
  props: CreateMediaJobProps & { caller: string; idempotencyKey?: string },
): MediaJobRequest => {
  const {
    workspaceId: _workspaceId,
    actorId: _actorId,
    caller: _caller,
    idempotencyKey: _idempotencyKey,
    ...request
  } = props
  return request
}
