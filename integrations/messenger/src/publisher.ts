import {
  asDeleteFailure,
  failure,
  invalidPayload,
  scrubToken,
} from "@chatbotx.io/utils/meta-graph-errors"
import type {
  SocialDeleteRequest,
  SocialDeleteResult,
  SocialPublisher,
  SocialPublishFailed,
  SocialPublishMedia,
  SocialPublishPartRequest,
  SocialPublishRequest,
  SocialPublishResult,
  SocialPublishStatusRequest,
} from "@chatbotx.io/utils/social-publisher"
import {
  checkpointFinalCall,
  FINAL_CALL_KEY,
  finalCallUnconfirmed,
  LOOKUP_SINCE_KEY,
} from "@chatbotx.io/utils/social-publisher"
import { z } from "zod"
import { logger } from "./lib/logger"
import { pagePostId } from "./lib/page-post-id"
import {
  callGraph,
  type GraphOutcome,
  isTrustedUploadUrl,
  uploadHostedVideo,
  VIDEO_HOST_URL,
} from "./publisher-graph"
import { lookUpPost, lookUpWhenUnanswered } from "./publisher-lookup"

/**
 * Facebook Page publisher. Verified against the official docs:
 * - Publish text/link (`POST /{page-id}/feed`: message, link), photo
 *   (`POST /{page-id}/photos`: url, caption, alt_text_custom -> {id, post_id}),
 *   delete (`DELETE /{post-id}` -> {success}), permalink
 *   `https://www.facebook.com/{post_id}`:
 *   https://developers.facebook.com/docs/pages-api/posts
 * - Multi-photo post: photos uploaded with `published=false`, then
 *   `POST /{page-id}/feed` with `message` and `attached_media[i]={"media_fbid":id}`;
 *   photos up to 10 MB (jpeg, bmp, png, gif, tiff):
 *   https://developers.facebook.com/docs/graph-api/reference/page/photos/
 * - Video: `POST /{page-id}/videos` on graph-video.facebook.com with `file_url`,
 *   `description`, `title` -> {id}; `DELETE /{video-id}` -> {success}:
 *   https://developers.facebook.com/docs/graph-api/reference/page/videos/ and
 *   https://developers.facebook.com/docs/graph-api/reference/video/
 * - Reel: `POST /{page-id}/video_reels` upload_phase=start -> {video_id,
 *   upload_url}; the `file_url` header is sent to `upload_url` (https on
 *   rupload.facebook.com only; else the documented path with the video id);
 *   status `GET /{video-id}?fields=status`; `upload_phase=finish`,
 *   `video_state=PUBLISHED`, `description`, `title`:
 *   https://developers.facebook.com/docs/video-api/guides/reels-publishing
 * - Stories: photo story `POST /{page-id}/photo_stories` (photo_id of an
 *   unpublished photo) -> {post_id}; video story `POST /{page-id}/video_stories`
 *   with the same start / upload / finish phases -> {post_id}:
 *   https://developers.facebook.com/documentation/video-api/page-stories-api
 * - First comment: `POST /{object-id}/comments` with `message` on the post,
 *   photo or video id, Page token with `pages_manage_engagement` -> {id}:
 *   https://developers.facebook.com/docs/graph-api/reference/object/comments/
 * Direct feed/photo calls have no provider-side identity to query, so after an
 * ambiguous failure the post is looked up on the Page (`publisher-lookup.ts`).
 * UNVERIFIED: that `finish` may be sent as soon as the upload phase reports
 * `complete` (the guide shows it right after the upload), the permalink of a
 * video or reel, and that DELETE works on a story post id.
 */

const PERMALINK_BASE = "https://www.facebook.com"

const idOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined

const toPublished = (
  outcome: GraphOutcome,
  idKey: string,
): SocialPublishResult => {
  if (!outcome.ok) {
    return outcome.failure
  }
  const postId = idOf(outcome.data[idKey]) ?? idOf(outcome.data.id)
  if (postId === undefined) {
    return failure(
      "unknown",
      "invalid_response",
      "Facebook accepted the request but returned no post id; the post may exist.",
      false,
    )
  }
  return {
    externalPostId: postId,
    permalink: `${PERMALINK_BASE}/${postId}`,
    status: "published",
  }
}

const FLOW_KEY = "flow"
const VIDEO_ID_KEY = "videoId"
const PHASE_KEY = "phase"
const UPLOADED_PHASE = "uploaded"
const FINISHING_PHASE = "finishing"
const UPLOAD_POLL_MS = 15_000
const PROCESSING_POLL_MS = 30_000

type UploadFlow = "reel" | "videoStory"

const isUploadFlow = (flow: string | undefined): flow is UploadFlow =>
  flow === "reel" || flow === "videoStory"

const uploadEdge = (flow: UploadFlow): string =>
  flow === "reel" ? "video_reels" : "video_stories"

const isVideo = (media: SocialPublishMedia): boolean =>
  media.mimeType.startsWith("video/")

type IdsOutcome =
  | { ids: string[]; ok: true }
  | { failure: SocialPublishFailed; ok: false }

/** Unpublished photos are not posts: a failure here is safe to retry. */
const uploadUnpublishedPhotos = async (
  request: SocialPublishRequest,
): Promise<IdsOutcome> => {
  const outcomes = await Promise.all(
    request.media.map((file) =>
      callGraph({
        accessToken: request.accessToken,
        method: "POST",
        params: {
          published: "false",
          url: file.url,
          ...(file.altText ? { alt_text_custom: file.altText } : {}),
        },
        path: `${request.destinationExternalId}/photos`,
      }),
    ),
  )
  const ids: string[] = []
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      return {
        failure: { ...outcome.failure, provablyNotCreated: true },
        ok: false,
      }
    }
    const id = idOf(outcome.data.id)
    if (id === undefined) {
      return {
        failure: failure(
          "unknown",
          "invalid_response",
          "Facebook accepted a photo but returned no id.",
          true,
        ),
        ok: false,
      }
    }
    ids.push(id)
  }
  return { ids, ok: true }
}

/**
 * The photos and the feed call run in ONE attempt: the marker was written
 * before it. The feed call leaves no provider-side identity, so its ambiguous
 * failure is settled by looking for the post on the Page.
 */
const publishMultiPhoto = async (
  request: SocialPublishRequest,
): Promise<SocialPublishResult> => {
  if (request.media.length < 1 || request.media.some(isVideo)) {
    return invalidPayload("A Facebook multi-photo post needs photos only.")
  }
  const photos = await uploadUnpublishedPhotos(request)
  if (!photos.ok) {
    return photos.failure
  }
  const params: Record<string, string> = {}
  photos.ids.forEach((id, index) => {
    params[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id })
  })
  const text = request.text?.trim() ?? ""
  if (text.length > 0) {
    params.message = text
  }
  return toPublished(
    await callGraph({
      accessToken: request.accessToken,
      method: "POST",
      params,
      path: `${request.destinationExternalId}/feed`,
    }),
    "id",
  )
}

const publishStory = async (
  request: SocialPublishRequest,
): Promise<SocialPublishResult> => {
  const [file] = request.media
  if (request.media.length !== 1 || file === undefined) {
    return invalidPayload("A Facebook story needs exactly one file.")
  }
  if (isVideo(file)) {
    return await startUpload(request, "videoStory")
  }
  const photos = await uploadUnpublishedPhotos(request)
  if (!photos.ok) {
    return photos.failure
  }
  const outcome = await callGraph({
    accessToken: request.accessToken,
    method: "POST",
    params: { photo_id: photos.ids[0] ?? "" },
    path: `${request.destinationExternalId}/photo_stories`,
  })
  return await toStory(outcome, request)
}

/**
 * Story permalink from the documented `GET /{page-id}/stories` (per story:
 * `post_id`, `url`). One call, bounded by `since` (the only documented filter)
 * to a window that still holds a story published seconds ago; the entry whose
 * `post_id` is ours supplies the `url`. Anything else gives null, never a built URL.
 */
const STORY_LOOKUP_WINDOW_SECONDS = 600

const readStoryPermalink = async (
  request: { accessToken: string; destinationExternalId: string },
  postId: string,
): Promise<string | null> => {
  // The story is already published: a lookup that throws (a malformed error
  // body, a parser surprise) must never turn that into a failure.
  try {
    return await findStoryPermalink(request, postId)
  } catch (err) {
    logger.warn(
      { err, postId },
      "facebook publisher: the story permalink lookup failed",
    )
    return null
  }
}

const findStoryPermalink = async (
  request: { accessToken: string; destinationExternalId: string },
  postId: string,
): Promise<string | null> => {
  const read = await callGraph({
    accessToken: request.accessToken,
    method: "GET",
    params: {
      since: String(
        Math.floor(Date.now() / 1000) - STORY_LOOKUP_WINDOW_SECONDS,
      ),
    },
    path: `${request.destinationExternalId}/stories`,
  })
  if (!(read.ok && Array.isArray(read.data.data))) {
    return null
  }
  const stories: unknown[] = read.data.data
  for (const story of stories) {
    if (typeof story !== "object" || story === null) {
      continue
    }
    const entry = story as { post_id?: unknown; url?: unknown }
    if (String(entry.post_id ?? "") === postId) {
      const link = textOf(entry.url)
      return link?.startsWith("https://") ? link : null
    }
  }
  return null
}

const toStory = async (
  outcome: GraphOutcome,
  request: { accessToken: string; destinationExternalId: string },
): Promise<SocialPublishResult> => {
  if (!outcome.ok) {
    return outcome.failure
  }
  const postId =
    idOf(outcome.data.post_id) ?? String(outcome.data.post_id ?? "")
  if (postId === "") {
    return failure(
      "unknown",
      "invalid_response",
      "Facebook accepted the story but returned no post id; it may exist.",
      false,
    )
  }
  return {
    externalPostId: postId,
    permalink: await readStoryPermalink(request, postId),
    status: "published",
  }
}

const optionTitle = (
  options: Record<string, boolean | string | number>,
): Record<string, string> =>
  typeof options.title === "string" && options.title.length > 0
    ? { title: options.title }
    : {}

/** The cover image is downloaded whole before it is uploaded; the cap protects the worker's memory. */
const COVER_IMAGE_MAX_BYTES = 8 * 1024 * 1024
const COVER_DOWNLOAD_TIMEOUT_MS = 30_000

/** Reads a body until the end, or `null` as soon as it passes the cap (the rest is never buffered). */
const readCapped = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> => {
  const declared = Number(response.headers.get("content-length"))
  if (declared > maxBytes || !response.body) {
    await response.body?.cancel()
    return null
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Downloads the uploaded cover so it can be sent as `thumb`. Nothing was sent to
 * Facebook yet, so a failure is safe to retry.
 */
const downloadCover = async (
  url: string,
): Promise<{ blob: Blob; filename: string } | SocialPublishFailed> => {
  const unavailable = () =>
    failure(
      "mediaInvalid",
      "cover_unavailable",
      "The cover image could not be downloaded.",
      true,
    )
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(COVER_DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return unavailable()
    }
    const bytes = await readCapped(response, COVER_IMAGE_MAX_BYTES)
    if (bytes === null || bytes.byteLength === 0) {
      return unavailable()
    }
    const type = response.headers.get("content-type") ?? ""
    return {
      blob: new Blob([bytes], type ? { type } : undefined),
      filename: new URL(url).pathname.split("/").pop() || "cover",
    }
  } catch {
    return unavailable()
  }
}

/**
 * Feed video: one call with a hosted file; the returned video id is the identity.
 * An uploaded cover is sent as `thumb` in a multipart form. Docs (Page Videos
 * reference, https://developers.facebook.com/docs/graph-api/reference/page/videos/):
 * `thumb` "The video thumbnail raw data to be uploaded and associated with a video."
 */
const publishVideo = async (
  request: SocialPublishRequest,
): Promise<SocialPublishResult> => {
  const [file] = request.media
  if (request.media.length !== 1 || file === undefined) {
    return invalidPayload("A Facebook video post needs exactly one video.")
  }
  const text = request.text?.trim() ?? ""
  const cover = request.coverUrl ? await downloadCover(request.coverUrl) : null
  if (cover && "status" in cover) {
    return cover
  }
  const outcome = await callGraph({
    accessToken: request.accessToken,
    baseUrl: VIDEO_HOST_URL,
    ...(cover ? { files: { thumb: cover } } : {}),
    method: "POST",
    params: {
      file_url: file.url,
      ...(text.length > 0 ? { description: text } : {}),
      ...optionTitle(request.options),
    },
    path: `${request.destinationExternalId}/videos`,
  })
  if (!outcome.ok) {
    return outcome.failure
  }
  const videoId = idOf(outcome.data.id)
  if (videoId === undefined) {
    return failure(
      "unknown",
      "invalid_response",
      "Facebook accepted the video but returned no id; the post may exist.",
      false,
    )
  }
  return {
    continuation: { [FLOW_KEY]: "video", [VIDEO_ID_KEY]: videoId },
    retryAfterMs: PROCESSING_POLL_MS,
    status: "pending",
  }
}

/** Reel / video story: start the session and hand the hosted file to the upload service. Nothing is public before `finish`. */
const startUpload = async (
  request: SocialPublishRequest,
  flow: UploadFlow,
): Promise<SocialPublishResult> => {
  const [file] = request.media
  if (request.media.length !== 1 || file === undefined || !isVideo(file)) {
    return invalidPayload(`A Facebook ${flow} needs exactly one video.`)
  }
  const started = await callGraph({
    accessToken: request.accessToken,
    method: "POST",
    params: { upload_phase: "start" },
    path: `${request.destinationExternalId}/${uploadEdge(flow)}`,
  })
  if (!started.ok) {
    return { ...started.failure, provablyNotCreated: true }
  }
  const videoId = idOf(started.data.video_id)
  if (videoId === undefined) {
    return failure(
      "unknown",
      "invalid_response",
      "Facebook started the upload but returned no video id.",
      true,
    )
  }
  // Absent → the documented built path; present but not a trusted https
  // rupload address (empty, a number, an object, another host) → refused.
  const rawUploadUrl: unknown = started.data.upload_url
  const uploadUrl = typeof rawUploadUrl === "string" ? rawUploadUrl : undefined
  if (
    rawUploadUrl !== undefined &&
    rawUploadUrl !== null &&
    !(uploadUrl && isTrustedUploadUrl(uploadUrl))
  ) {
    // Nothing was uploaded: the session only exists on Facebook's side.
    return failure(
      "mediaInvalid",
      "upload_url_untrusted",
      "Facebook returned an upload address that is not on its upload host.",
      true,
    )
  }
  const uploaded = await uploadHostedVideo({
    accessToken: request.accessToken,
    fileUrl: file.url,
    uploadUrl,
    videoId,
  })
  if (!uploaded.ok) {
    return uploaded.failure
  }
  return {
    continuation: {
      [FLOW_KEY]: flow,
      [PHASE_KEY]: UPLOADED_PHASE,
      [VIDEO_ID_KEY]: videoId,
    },
    retryAfterMs: UPLOAD_POLL_MS,
    status: "pending",
  }
}

const publishOnce = async (
  request: SocialPublishRequest,
): Promise<SocialPublishResult> => {
  const { accessToken, destinationExternalId: pageId } = request
  const text = request.text?.trim() ?? ""

  if (request.contentType === "text") {
    if (text.length === 0) {
      return invalidPayload("A Facebook text post needs text.")
    }
    return toPublished(
      await callGraph({
        accessToken,
        method: "POST",
        params: { message: text },
        path: `${pageId}/feed`,
      }),
      "id",
    )
  }

  if (request.contentType === "link") {
    if (!request.linkUrl) {
      return invalidPayload("A Facebook link post needs a link.")
    }
    const params: Record<string, string> = { link: request.linkUrl }
    if (text.length > 0) {
      params.message = text
    }
    return toPublished(
      await callGraph({
        accessToken,
        method: "POST",
        params,
        path: `${pageId}/feed`,
      }),
      "id",
    )
  }

  if (request.contentType === "image") {
    const [image] = request.media
    if (request.media.length !== 1 || image === undefined) {
      return invalidPayload("A Facebook image post needs exactly one image.")
    }
    const params: Record<string, string> = { url: image.url }
    if (text.length > 0) {
      params.caption = text
    }
    return toPublished(
      await callGraph({
        accessToken,
        method: "POST",
        params,
        path: `${pageId}/photos`,
      }),
      "post_id",
    )
  }

  if (request.contentType === "carousel") {
    return await publishMultiPhoto(request)
  }
  if (request.contentType === "story") {
    return await publishStory(request)
  }
  if (request.contentType === "video") {
    return await publishVideo(request)
  }
  if (request.contentType === "reel") {
    return await startUpload(request, "reel")
  }
  return invalidPayload(
    `Facebook publishing does not support the ${request.contentType} content type yet.`,
  )
}

const publish = async (
  request: SocialPublishRequest,
): Promise<SocialPublishResult> => {
  const startedAt = new Date()
  return lookUpWhenUnanswered(await publishOnce(request), startedAt)
}

type VideoStatus = {
  error: string | null
  publishStatus: string | null
  uploadStatus: string | null
  videoStatus: string | null
}

const COMPLETE_VALUES: readonly string[] = ["complete", "completed"]

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null

const phaseOf = (
  status: Record<string, unknown>,
  key: string,
): Record<string, unknown> => {
  const phase = status[key]
  return typeof phase === "object" && phase !== null
    ? (phase as Record<string, unknown>)
    : {}
}

const errorMessageOf = (phase: Record<string, unknown>): string | null => {
  const error = phase.error
  return typeof error === "object" && error !== null
    ? (textOf((error as { message?: unknown }).message) ?? "error")
    : null
}

const parseVideoStatus = (data: Record<string, unknown>): VideoStatus => {
  const status =
    typeof data.status === "object" && data.status !== null
      ? (data.status as Record<string, unknown>)
      : {}
  const uploading = phaseOf(status, "uploading_phase")
  const processing = phaseOf(status, "processing_phase")
  const publishing = phaseOf(status, "publishing_phase")
  return {
    error:
      errorMessageOf(processing) ??
      errorMessageOf(publishing) ??
      (textOf(uploading.status) === "error" ? "upload error" : null),
    publishStatus: textOf(publishing.publish_status),
    uploadStatus: textOf(uploading.status),
    videoStatus: textOf(status.video_status),
  }
}

const absolutePermalink = (value: unknown): string | null => {
  const link = textOf(value)
  if (link === null) {
    return null
  }
  return link.startsWith("http") ? link : `${PERMALINK_BASE}${link}`
}

/**
 * A published video is known by the post it lives in, like every other post:
 * its comments, counts and feed entry all carry that id, not the video's. The
 * video id is only a fallback for a video Facebook returns without a post.
 */
const publishedVideo = (
  request: SocialPublishStatusRequest,
  videoId: string,
  data: Record<string, unknown>,
): SocialPublishResult => {
  const postId = idOf(data.post_id)
  return {
    externalPostId: postId
      ? pagePostId(request.destinationExternalId, postId)
      : videoId,
    permalink: absolutePermalink(data.permalink_url),
    status: "published",
  }
}

const pendingVideo = (
  continuation: Record<string, string>,
  retryAfterMs: number,
): SocialPublishResult => ({ continuation, retryAfterMs, status: "pending" })

/** The upload is complete: end the session and publish (the call that creates the reel / story). */
const finishUpload = async (
  request: SocialPublishStatusRequest,
  flow: UploadFlow,
  videoId: string,
): Promise<SocialPublishResult> => {
  // Stored before the call: if the worker dies in it, recovery sees the marker
  // and hands the target to a person instead of finishing a second time.
  if (!(await checkpointFinalCall(request))) {
    return pendingVideo(request.continuation, UPLOAD_POLL_MS)
  }
  const text = request.text?.trim() ?? ""
  const outcome = await callGraph({
    accessToken: request.accessToken,
    method: "POST",
    params: {
      upload_phase: "finish",
      video_id: videoId,
      ...(flow === "reel"
        ? {
            video_state: "PUBLISHED",
            ...(text.length > 0 ? { description: text } : {}),
            ...optionTitle(request.options),
          }
        : {}),
    },
    path: `${request.destinationExternalId}/${uploadEdge(flow)}`,
  })
  if (!outcome.ok) {
    return outcome.failure
  }
  if (flow === "videoStory") {
    return await toStory(outcome, request)
  }
  return pendingVideo(
    {
      [FLOW_KEY]: flow,
      [PHASE_KEY]: FINISHING_PHASE,
      [VIDEO_ID_KEY]: videoId,
    },
    PROCESSING_POLL_MS,
  )
}

/**
 * A failed status read says nothing about the post: it only describes the GET.
 * A rate-limited read keeps polling the same continuation (recovery bounds it
 * with the processing timeout). Any other failure, once the video exists and
 * publishes on its own, is never "provably not created": a person decides.
 */
const statusReadFailure = (
  request: SocialPublishStatusRequest,
  flow: string | undefined,
  readFailure: SocialPublishFailed,
): SocialPublishResult => {
  if (readFailure.category === "rateLimited") {
    return pendingVideo(
      request.continuation,
      Math.max(readFailure.retryAfterMs ?? 0, PROCESSING_POLL_MS),
    )
  }
  const publishesOnItsOwn =
    flow === "video" || request.continuation[PHASE_KEY] === FINISHING_PHASE
  return publishesOnItsOwn
    ? { ...readFailure, provablyNotCreated: false }
    : readFailure
}

const checkStatus = async (
  request: SocialPublishStatusRequest,
): Promise<SocialPublishResult> => {
  if (request.continuation[LOOKUP_SINCE_KEY] !== undefined) {
    return await lookUpPost(request)
  }
  const flow = request.continuation[FLOW_KEY]
  const videoId = request.continuation[VIDEO_ID_KEY]
  if (
    isUploadFlow(flow) &&
    request.continuation[PHASE_KEY] !== FINISHING_PHASE &&
    request.continuation[FINAL_CALL_KEY] !== undefined
  ) {
    // The finish call may have been sent: a second one could post twice.
    return finalCallUnconfirmed()
  }
  if (!videoId || (flow !== "video" && !isUploadFlow(flow))) {
    return failure(
      "payloadInvalid",
      "no_continuation",
      "Only videos, reels and video stories have a pending state to check.",
      false,
    )
  }
  const read = await callGraph({
    accessToken: request.accessToken,
    method: "GET",
    params: { fields: "status,permalink_url,post_id" },
    path: videoId,
  })
  if (!read.ok) {
    return statusReadFailure(request, flow, read.failure)
  }
  const status = parseVideoStatus(read.data)
  if (status.error !== null || status.videoStatus === "upload_failed") {
    // The video object exists: a person decides, never an automatic second post.
    return failure(
      "mediaInvalid",
      "video_error",
      scrubToken(status.error ?? "The upload failed.", request.accessToken),
      flow === "video"
        ? false
        : request.continuation[PHASE_KEY] !== FINISHING_PHASE,
    )
  }
  if (status.videoStatus === "expired") {
    return failure(
      "mediaInvalid",
      "video_expired",
      "The video expired before it was published.",
      flow !== "video",
    )
  }
  if (flow === "video") {
    return status.videoStatus === "ready"
      ? publishedVideo(request, videoId, read.data)
      : pendingVideo(request.continuation, PROCESSING_POLL_MS)
  }
  if (request.continuation[PHASE_KEY] === FINISHING_PHASE) {
    return status.publishStatus === "published"
      ? publishedVideo(request, videoId, read.data)
      : pendingVideo(request.continuation, PROCESSING_POLL_MS)
  }
  if (
    status.uploadStatus !== null &&
    COMPLETE_VALUES.includes(status.uploadStatus)
  ) {
    return await finishUpload(request, flow, videoId)
  }
  return pendingVideo(request.continuation, UPLOAD_POLL_MS)
}

const attachedVideoSchema = z.object({
  attachments: z.object({
    data: z.array(z.object({ target: z.object({ id: z.string() }) })).min(1),
  }),
})

/**
 * What to delete. Meta documents deleting a video by its own id, so the post of
 * a video or reel is first asked which video it carries.
 */
const deletePathOf = async (
  request: SocialDeleteRequest,
): Promise<{ path: string } | { refused: SocialPublishFailed }> => {
  const { contentType, externalPostId } = request
  const isVideoPost =
    (contentType === "video" || contentType === "reel") &&
    externalPostId.includes("_")
  if (!isVideoPost) {
    return { path: externalPostId }
  }
  const read = await callGraph({
    accessToken: request.accessToken,
    method: "GET",
    params: { fields: "attachments{target{id}}" },
    path: externalPostId,
  })
  if (!read.ok) {
    return { refused: read.failure }
  }
  const post = attachedVideoSchema.safeParse(read.data)
  const videoId = post.data?.attachments.data[0]?.target.id
  return videoId
    ? { path: videoId }
    : {
        refused: failure(
          "unknown",
          "invalid_response",
          "Facebook did not say which video the post carries.",
          false,
        ),
      }
}

const deletePost = async (
  request: SocialDeleteRequest,
): Promise<SocialDeleteResult> => {
  const target = await deletePathOf(request)
  if ("refused" in target) {
    return asDeleteFailure(target.refused)
  }
  const outcome = await callGraph({
    accessToken: request.accessToken,
    method: "DELETE",
    params: {},
    path: target.path,
  })
  if (!outcome.ok) {
    return asDeleteFailure(outcome.failure)
  }
  return outcome.data.success === false
    ? failure(
        "unknown",
        "delete_rejected",
        "Facebook did not delete the post.",
        false,
      )
    : { deleted: true }
}

/**
 * The first comment, written by the Page under its own post. A direct call with
 * no provider-side identity to query, like a feed post: an ambiguous failure is
 * never `provablyNotCreated`.
 */
const publishPart = async (
  request: SocialPublishPartRequest,
): Promise<SocialPublishResult> => {
  const text = request.text.trim()
  if (request.kind !== "firstComment") {
    return invalidPayload("Facebook publishes a first comment only.")
  }
  if (text.length === 0) {
    return invalidPayload("A Facebook comment needs text.")
  }
  const published = toPublished(
    await callGraph({
      accessToken: request.accessToken,
      method: "POST",
      params: { message: text },
      path: `${request.replyToExternalPostId}/comments`,
    }),
    "id",
  )
  // A comment's web address is not documented: none is made up.
  return published.status === "published"
    ? { ...published, permalink: null }
    : published
}

export const facebookPublisher: SocialPublisher = {
  checkStatus,
  delete: deletePost,
  looksUpLostPosts: true,
  publish,
  publishPart,
}
