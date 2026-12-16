/**
 * EvoLink (a reseller of the Seedance 2.0 models) video generation adapter.
 *
 * Written from the official documentation on 2026-12-16:
 * - https://evolink.ai/docs/en/api-manual/video-series/seedance/seedance-2.0-mini/seedance-2.0-mini-text-to-video.md
 *   (and the `image-to-video` and `reference-to-video` pages beside it)
 * - https://evolink.ai/docs/en/api-manual/task-management/get-task-detail.md
 * - https://evolink.ai/docs/en/api-manual/task-management/error-codes.md
 *
 * Create `POST {base}/videos/generations` (answer `{ id }`), get `GET
 * {base}/tasks/{id}`, bearer auth, statuses `pending` `processing`
 * `completed` `failed`, the video in `results[0]`. The model id names what the
 * video is made from (`-text-to-video`, `-image-to-video`,
 * `-reference-to-video`). Differences from ModelArk that matter here: pictures
 * must be at an address its servers can open (no data URL), there is no
 * watermark option and no endpoint to cancel a task, and a failed task is not
 * charged.
 */
import { aiVideoRefusalOf } from "@chatbotx.io/utils/video-models"
import { z } from "zod"
import {
  type VideoGenerationProvider,
  type VideoPollResult,
  VideoProviderError,
  type VideoProviderErrorCode,
} from "./provider"
import { providerErrorDetail, readError } from "./seedance-errors"

const REQUEST_TIMEOUT_MS = 30_000

const createResponse = z.object({ id: z.string().min(1) })
const taskResponse = z.object({
  error: z
    .object({ code: z.string().nullish(), message: z.string().nullish() })
    .nullish(),
  results: z.array(z.string()).nullish(),
  status: z.string(),
})

/** What a documented error code means for a job; a code not here is decided by the HTTP status. */
const ERROR_CODES: Partial<Record<string, VideoProviderErrorCode>> = {
  content_policy_violation: "videoContentRejected",
  generation_timeout: "videoTimeout",
  insufficient_quota: "videoAccountOverdue",
  model_access_denied: "videoModelNotOpen",
  quota_exceeded: "videoQuotaExceeded",
}
const errorCodeOf = (
  code: string | null,
): VideoProviderErrorCode | undefined => (code ? ERROR_CODES[code] : undefined)

/** The error of a refused create call: the documented `error.code` first, then the HTTP status. */
async function submitRefusal(
  response: Response,
  apiKey: string,
): Promise<VideoProviderError> {
  const error = await readError(response)
  const known = errorCodeOf(error.code)
  if (known) {
    return new VideoProviderError(
      known,
      `The video provider answered ${error.code}`,
    )
  }
  switch (response.status) {
    case 401:
    case 403:
      return new VideoProviderError(
        "integrationUnavailable",
        "The video provider rejected the API key",
      )
    case 402:
      return new VideoProviderError(
        "videoAccountOverdue",
        "The account has no credits left",
      )
    case 429:
      return new VideoProviderError("rateLimited", "The video provider is busy")
    default:
      return new VideoProviderError(
        "videoRejected",
        `The video provider refused the request (${response.status})`,
        providerErrorDetail(error, apiKey),
      )
  }
}

/** Answers that say "ask again later": request timeout, too early, rate limit. */
const TRY_AGAIN_STATUSES = new Set([408, 425, 429])

export function createEvolinkProvider(props: {
  apiKey: string
  baseUrl: string
  /** For tests. */
  fetch?: typeof globalThis.fetch
  model: string
}): VideoGenerationProvider {
  const doFetch = props.fetch ?? globalThis.fetch
  const headers = {
    Authorization: `Bearer ${props.apiKey}`,
    "Content-Type": "application/json",
  }
  const withTimeout = (signal: AbortSignal) =>
    AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])

  return {
    async submit({
      aspect,
      audio,
      imageUrl,
      prompt,
      referenceImageUrls,
      resolution,
      seconds,
      signal,
    }) {
      const refusal = aiVideoRefusalOf(props.model, {
        aspect,
        audio,
        hasImage: Boolean(imageUrl),
        referenceImageCount: referenceImageUrls.length,
        resolution,
        seconds,
      })
      if (refusal) {
        throw new VideoProviderError("videoOptionUnsupported", refusal)
      }
      const imageUrls = imageUrl ? [imageUrl] : referenceImageUrls
      if (imageUrls.some((url) => url.startsWith("data:"))) {
        const reason =
          "EvoLink opens the pictures itself, so this server's storage must have a public address."
        throw new VideoProviderError("videoOptionUnsupported", reason, reason)
      }
      const textMode = imageUrls.length === 0 ? "text" : "reference"
      const madeFrom = imageUrl ? "image" : textMode
      let response: Response
      try {
        response = await doFetch(`${props.baseUrl}/videos/generations`, {
          body: JSON.stringify({
            // With a first frame the picture sets the shape, uncropped.
            aspect_ratio: imageUrl ? "adaptive" : aspect,
            duration: seconds,
            generate_audio: audio,
            ...(imageUrls.length > 0 ? { image_urls: imageUrls } : {}),
            model: `${props.model}-${madeFrom}-to-video`,
            prompt,
            quality: resolution,
          }),
          headers,
          method: "POST",
          signal: withTimeout(signal),
        })
      } catch {
        // Sent, but nobody knows whether the provider has it.
        throw new VideoProviderError(
          "resultUnknown",
          "The request to the video provider was lost",
        )
      }
      if (response.status >= 500) {
        throw new VideoProviderError(
          "resultUnknown",
          `The video provider answered ${response.status}`,
        )
      }
      if (!response.ok) {
        throw await submitRefusal(response, props.apiKey)
      }
      const parsed = createResponse.safeParse(
        await response.json().catch(() => null),
      )
      if (!parsed.success) {
        throw new VideoProviderError(
          "resultUnknown",
          "The video provider's answer had no task id",
        )
      }
      return { taskId: parsed.data.id }
    },

    async poll({ signal, taskId }): Promise<VideoPollResult> {
      let response: Response
      try {
        response = await doFetch(
          `${props.baseUrl}/tasks/${encodeURIComponent(taskId)}`,
          { headers, method: "GET", signal: withTimeout(signal) },
        )
      } catch (err) {
        if (signal.aborted) {
          throw err
        }
        return { status: "pending" }
      }
      if (response.status >= 500 || TRY_AGAIN_STATUSES.has(response.status)) {
        return { status: "pending" }
      }
      if (response.status === 401 || response.status === 403) {
        return { status: "pending", unauthorized: true }
      }
      if (!response.ok) {
        const error = await readError(response)
        return {
          detail: providerErrorDetail(error, props.apiKey),
          reason: error.code ?? `http${response.status}`,
          status: "failed",
        }
      }
      const parsed = taskResponse.safeParse(
        await response.json().catch(() => null),
      )
      if (!parsed.success) {
        return { status: "pending" }
      }
      const task = parsed.data
      if (task.status === "pending" || task.status === "processing") {
        return { status: "pending" }
      }
      if (task.status === "completed") {
        const videoUrl = task.results?.[0]
        return videoUrl
          ? { status: "done", videoUrl }
          : { reason: "noVideoUrl", status: "failed" }
      }
      const error = {
        code: task.error?.code ?? null,
        message: task.error?.message ?? null,
      }
      const errorCode = errorCodeOf(error.code)
      const detail = providerErrorDetail(error, props.apiKey)
      return {
        ...(errorCode ? { errorCode } : { detail }),
        // Never the raw message: it can echo a prompt or a key.
        reason: error.code ?? detail ?? task.status,
        status: "failed",
      }
    },

    cancel() {
      // The task answers `can_cancel: false` and no endpoint cancels one.
      return Promise.reject(new Error("EvoLink cannot cancel a video task"))
    },
  }
}
