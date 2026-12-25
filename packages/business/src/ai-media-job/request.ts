import {
  aiMediaJobRepository,
  mediaLibraryFileRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import { localDateOf, resolveZonedInstant } from "@chatbotx.io/utils/recurrence"
import {
  type AiVideoResolution,
  aiVideoBlockOf,
  aiVideoRefusalOf,
  isSeedanceModel,
  SEEDANCE_MODEL_CAPABILITIES,
} from "@chatbotx.io/utils/video-models"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import {
  MAX_SOCIAL_MEDIA_PER_POST,
  type MediaImportSession,
} from "../social-post/media"
import { findWorkspaceTimezone } from "../social-post/workspace-timezone"
import {
  assertVoiceName,
  postAiChoiceService,
} from "../social-post-ai/ai-choice.service"
import { videoSettingsOf } from "../social-post-ai/model-choice"
import { workspaceService } from "../workspace/service"
import { withFix } from "./fix-error"
import type {
  CreateMediaJobProps,
  CreateMediaProps,
  MediaJobRequest,
  StoredMediaJobRequest,
  StoredSpeech,
} from "./types"

/** The speech a voiced video reads with: the voice asked for, else the choice of the workspace, as of now. */
export async function speechOf(props: {
  voiceName?: string
  workspaceId: string
}): Promise<StoredSpeech | null> {
  const resolved = await postAiChoiceService.resolve({
    task: "voice",
    workspaceId: props.workspaceId,
  })
  if (!resolved) {
    return null
  }
  if (props.voiceName) {
    await assertVoiceName({
      voiceName: props.voiceName,
      workspaceId: props.workspaceId,
      resolved,
    })
  }
  const { integrationId, model, voice } = resolved.choice
  if (resolved.platformModel) {
    const { ownerId, tenantId } = await workspaceService.findById({
      id: props.workspaceId,
      fresh: true,
    })
    const entry = resolved.platformModel
    return {
      provider: integrationId,
      model: entry.model,
      voice: props.voiceName ?? voice,
      platform: {
        ownerId,
        tenantId,
        provider: "openai",
        providerModelId: entry.providerModel || entry.model,
        free: resolved.platformFree === true,
      },
    }
  }
  return {
    model,
    provider: integrationId,
    ...((props.voiceName ?? voice) ? { voice: props.voiceName ?? voice } : {}),
  }
}

/** Every scene image must be an image of this workspace, found with ONE query. */
async function assertSceneFiles(props: {
  field:
    | "scenes"
    | "slides"
    | "startMediaFileId"
    | "startImageUrl"
    | "referenceMediaFileIds"
    | "referenceImageUrls"
  workspaceId: string
  scenes: { mediaFileId: string | null }[]
}): Promise<void> {
  const ids = [
    ...new Set(
      props.scenes.flatMap((scene) =>
        scene.mediaFileId ? [scene.mediaFileId] : [],
      ),
    ),
  ]
  if (ids.length === 0) {
    return
  }
  const files = await mediaLibraryFileRepository.findByIds({
    ids,
    workspaceId: props.workspaceId,
  })
  const found = new Map(files.map((file) => [file.id, file]))
  const missing = ids.find((id) => !found.has(id))
  if (missing) {
    throw notFoundException(`MediaLibraryFile ${missing} not found`)
  }
  const notImage = files.find((file) => !file.mimeType.startsWith("image/"))
  if (notImage) {
    throw validationException(
      props.field,
      `MediaLibraryFile ${notImage.id} is not an image`,
    )
  }
}

/**
 * Imports the pictures that the rows of a request (a video's scenes, a
 * carousel's slides) named by `url` into the library, before any job row
 * exists, through the importer posts use (it connects only to addresses the
 * SSRF guard vetted and stores only image formats). The session remembers what
 * it made so a call that does not create a job can remove it. Returns the rows
 * with a library id instead of the `url`.
 */
async function importPictureUrls<
  Row extends { mediaFileId: string | null; url?: string },
>(props: {
  field: "scenes" | "slides" | "startImageUrl" | "referenceImageUrls"
  rows: Row[]
  session: MediaImportSession
}): Promise<Omit<Row, "url">[]> {
  const withUrl = props.rows.flatMap((row, index) =>
    row.url ? [{ index, url: row.url }] : [],
  )
  // A model may take more pictures than a post holds: at most a post's worth at
  // a time, all within the session's one size and time budget.
  const imported: Awaited<ReturnType<MediaImportSession["resolve"]>> = []
  for (let at = 0; at < withUrl.length; at += MAX_SOCIAL_MEDIA_PER_POST) {
    const batch = withUrl.slice(at, at + MAX_SOCIAL_MEDIA_PER_POST)
    imported.push(
      ...(await props.session.resolve(batch.map(({ url }) => ({ url })))),
    )
  }
  const notImage = imported.find((item) => item.kind !== "image")
  if (notImage) {
    throw validationException(props.field, "A picture must be an image")
  }
  const idByRow = new Map(
    withUrl.map(({ index }, at) => [
      index,
      imported[at]?.mediaLibraryFileId ?? null,
    ]),
  )
  return props.rows.map(({ url: _url, ...row }, index) => ({
    ...row,
    mediaFileId: idByRow.get(index) ?? row.mediaFileId,
  }))
}

/**
 * The job an earlier identical call made, or `null`. Looked up before anything
 * is checked, downloaded or taken from the day's allowance, so a repeat is
 * answered even when the post, the account or the limits changed since. A key
 * the caller chose names one request: another one under it is 422.
 */
export async function findRepeatedJob(props: {
  askedHash: string
  idempotencyKey: string
  isCallerKey: boolean
  workspaceId: string
}): Promise<string | null> {
  const earlier = await aiMediaJobRepository.findReplayable({
    idempotencyKey: props.idempotencyKey,
    replayAnyStatus: props.isCallerKey,
    workspaceId: props.workspaceId,
  })
  if (!earlier) {
    return null
  }
  if (
    props.isCallerKey &&
    (earlier.input as { askedHash?: string }).askedHash !== props.askedHash
  ) {
    throw keyReusedException()
  }
  return earlier.id
}

const keyReusedException = () =>
  new ChatbotXException(
    "This idempotencyKey was already used with a different request.",
    "idempotencyKeyReused",
    422,
  )

/** A draft of this workspace, so a job cannot name another workspace's post or a post already out. */
async function assertAttachableDraft(props: {
  postId: string
  workspaceId: string
}): Promise<void> {
  const post = await socialPostRepository.findForWorkspace({
    id: props.postId,
    workspaceId: props.workspaceId,
  })
  if (!post) {
    throw notFoundException("Post not found")
  }
  if (post.status !== "draft") {
    throw validationException(
      "attachToSocialPostId",
      "Only a draft can have the file attached",
    )
  }
}

/**
 * Everything an AI video needs before it may cost money, in the order the
 * caller should fix it: the seller's agreement (422), the operator's switch
 * (409 `aiVideoDisabled`), a connected account (409 `aiVideoNotConnected`),
 * options the model allows (422 `videoOptionUnsupported`), a start image of
 * this workspace. Returns the daily limit the insert must enforce: at most
 * `POST_AI_VIDEOS_PER_DAY` since midnight in the workspace's time zone.
 */
async function aiVideoPreflight(
  props: Extract<CreateMediaJobProps, { kind: "aiVideo" }>,
): Promise<{
  max: number
  model: string
  resolution: AiVideoResolution
  since: Date
  watermark: boolean
}> {
  if (props.confirmedCost !== true) {
    throw validationException(
      "confirmedCost",
      "An AI video is charged to your video provider account. Send confirmedCost: true once the seller agreed.",
    )
  }
  const { aiVideosPerDay } = postAiLimits()
  const video = await postAiChoiceService.resolve({
    task: "video",
    workspaceId: props.workspaceId,
  })
  const block = aiVideoBlockOf({
    connected: video !== null,
    perDay: aiVideosPerDay,
  })
  if (block === "off") {
    throw withFix(
      "AI video is turned off on this server.",
      "aiVideoDisabled",
      409,
      "Make a video from images and text instead (kind: video).",
    )
  }
  if (!video) {
    throw withFix(
      "No AI video provider is connected to this workspace.",
      "aiVideoNotConnected",
      409,
      `Connect Seedance at /space/${props.workspaceId}/settings/integrations/seedance (or with connections.create), then try again.`,
    )
  }
  // The request's choice, else the "AI in use" video choice.
  const defaults = videoSettingsOf(video.choice)
  const resolution = props.resolution ?? defaults.resolution
  const refusal = aiVideoRefusalOf(video.choice.model, {
    aspect: props.aspect,
    audio: props.audio,
    hasImage: Boolean(props.startMediaFileId || props.startImageUrl),
    referenceImageCount:
      (props.referenceMediaFileIds?.length ?? 0) +
      (props.referenceImageUrls?.length ?? 0),
    resolution,
    seconds: props.seconds,
  })
  if (refusal) {
    throw new ChatbotXException(refusal, "videoOptionUnsupported", 422)
  }
  await assertSceneFiles({
    field: "startMediaFileId",
    scenes: [{ mediaFileId: props.startMediaFileId }],
    workspaceId: props.workspaceId,
  })
  await assertSceneFiles({
    field: "referenceMediaFileIds",
    scenes: (props.referenceMediaFileIds ?? []).map((mediaFileId) => ({
      mediaFileId,
    })),
    workspaceId: props.workspaceId,
  })
  const timezone = await findWorkspaceTimezone(props.workspaceId)
  const now = new Date()
  return {
    max: aiVideosPerDay,
    model: video.choice.model,
    resolution: resolution as AiVideoResolution,
    since: resolveZonedInstant(localDateOf(now, timezone), "00:00", timezone),
    // A provider without the option makes none, whatever was saved for another.
    watermark:
      isSeedanceModel(video.choice.model) &&
      SEEDANCE_MODEL_CAPABILITIES[video.choice.model].watermark &&
      (props.watermark ?? defaults.watermark),
  }
}

/** What must hold before anything is imported or stored. Returns the daily limit the insert must enforce (AI video only). */
export async function preflightCreate(
  props: CreateMediaProps,
): Promise<Awaited<ReturnType<typeof aiVideoPreflight>> | undefined> {
  if (props.kind === "video") {
    // The schema only knows the highest value an operator may set.
    const { maxScenes } = postAiLimits()
    if (props.scenes.length > maxScenes) {
      throw validationException(
        "scenes",
        `A video has at most ${maxScenes} scenes on this server. Send fewer scenes.`,
        { max: maxScenes },
      )
    }
  }
  if (props.attachToSocialPostId) {
    await assertAttachableDraft({
      postId: props.attachToSocialPostId,
      workspaceId: props.workspaceId,
    })
  }
  return props.kind === "aiVideo" ? await aiVideoPreflight(props) : undefined
}

/**
 * The request as stored on the row, with `askedHash` (the hash of what the
 * caller asked: a repeat with the same key is recognised by it, never by the
 * fields the server adds, which may differ on the repeat). A request that names
 * pictures by `url` imports them into the library first (recorded in `session`
 * so a call that creates no job removes them).
 */
export async function storedRequestOf(input: {
  asked: MediaJobRequest
  askedHash: string
  props: CreateMediaProps
  session: MediaImportSession
}): Promise<StoredMediaJobRequest> {
  const { asked, askedHash, props, session } = input
  let stored: StoredMediaJobRequest = asked
  if (props.kind === "video" || props.kind === "carousel") {
    const imported =
      props.kind === "video"
        ? {
            scenes: await importPictureUrls({
              field: "scenes",
              rows: props.scenes,
              session,
            }),
          }
        : {
            slides: await importPictureUrls({
              field: "slides",
              rows: props.slides,
              session,
            }),
          }
    await assertSceneFiles({
      field: imported.scenes ? "scenes" : "slides",
      scenes: imported.scenes ?? imported.slides ?? [],
      workspaceId: props.workspaceId,
    })
    // What this call imported is the job's: cleaned up with it.
    stored = {
      ...stored,
      ...(session.importedFileIds.length > 0
        ? { importedFileIds: session.importedFileIds }
        : {}),
      ...imported,
    }
  }
  if (
    props.kind === "aiVideo" &&
    (props.startImageUrl || props.referenceImageUrls?.length)
  ) {
    const [start] = await importPictureUrls({
      field: "startImageUrl",
      rows: [{ mediaFileId: props.startMediaFileId, url: props.startImageUrl }],
      session,
    })
    await assertSceneFiles({
      field: "startMediaFileId",
      scenes: start ? [start] : [],
      workspaceId: props.workspaceId,
    })
    const references = await importPictureUrls({
      field: "referenceImageUrls",
      rows: [
        ...(props.referenceMediaFileIds ?? []).map((mediaFileId) => ({
          mediaFileId,
        })),
        ...(props.referenceImageUrls ?? []).map((url) => ({
          mediaFileId: null,
          url,
        })),
      ],
      session,
    })
    await assertSceneFiles({
      field: "referenceMediaFileIds",
      scenes: references,
      workspaceId: props.workspaceId,
    })
    const {
      workspaceId: _workspaceId,
      actorId: _actorId,
      caller: _caller,
      idempotencyKey: _idempotencyKey,
      startImageUrl: _startImageUrl,
      referenceImageUrls: _referenceImageUrls,
      ...rest
    } = props
    // The copies are this job's: cleaned up with it. They are made before the
    // locked insert, so a request the limits refuse (409/429) has downloaded
    // them once; the `result.outcome !== "created"` branch below removes them at once.
    stored = {
      ...rest,
      importedFileIds: session.importedFileIds,
      referenceMediaFileIds: references.flatMap(({ mediaFileId }) =>
        mediaFileId ? [mediaFileId] : [],
      ),
      startMediaFileId: start?.mediaFileId ?? null,
    }
  }
  return { ...stored, askedHash }
}

/** The id of the job a call that created nothing answers with, or the refusal it ends in. */
export function idOfRefusedOrReplayed(
  result: Exclude<
    Awaited<ReturnType<typeof aiMediaJobRepository.createWithinLimit>>,
    { outcome: "created" }
  >,
): string {
  switch (result.outcome) {
    case "limitReached":
      throw withFix(
        "A job of this kind is already running for this workspace.",
        "mediaJobInProgress",
        409,
        "Wait for it to finish, or cancel it with posts.ai.cancelMedia, then try again.",
      )
    case "dailyLimitReached":
      throw withFix(
        "This workspace reached its AI video limit for today.",
        "aiVideoDailyLimit",
        429,
        "Try again tomorrow (the day ends at midnight in the workspace time zone), or make a video from images and text.",
      )
    case "keyReused":
      throw keyReusedException()
    default:
      return result.job.id
  }
}
