/**
 * Seedance (BytePlus ModelArk) video generation adapter.
 *
 * Checked against the official documentation on 2026-12-05 (no real call has
 * been made yet: nobody had a key; the tests use responses copied from the
 * documented examples):
 * - https://docs.byteplus.com/docs/en/modelark/seedance-2-5.md
 * - https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md
 * - https://docs.byteplus.com/docs/en/modelark/video-generation-tutorial.md
 *
 * What the docs settle: create `POST {base}/contents/generations/tasks`
 * (answer `{ id }`), get `GET .../tasks/{id}`, cancel or delete `DELETE
 * .../tasks/{id}` (only a queued task can be cancelled), bearer auth, statuses
 * `queued` `running` `succeeded` `failed` `expired` and `cancelled` (a normal
 * status of a cancelled task), `content.video_url` kept 24 hours, a first frame
 * "only supports `adaptive`" on the 2.5 series (the 2.0 series also takes a
 * ratio), `duration` 4-30 s (2.5) or 4-15 s (2.0), audio through
 * `generate_audio`, `resolution` per model, `watermark` (default false),
 * `execution_expires_after` [3600, 259200], and that neither the 2.5 nor the
 * 2.0 series accepts a reference image with a real person's face. Error
 * answers carry `error.code` (the error-codes page lists them); a failed
 * task's `error` has the same `code` and `message`.
 */
import { AI_VIDEO_TIMEOUT_MS } from "@chatbotx.io/database/partials"
import { aiVideoRefusalOf } from "@chatbotx.io/utils/video-models"
import { z } from "zod"
import {
  type VideoGenerationProvider,
  type VideoPollResult,
  VideoProviderError,
} from "./provider"
import {
  isAuthRejection,
  providerErrorCodeOf,
  providerErrorDetail,
  readError,
} from "./seedance-errors"

const createResponse = z.object({ id: z.string().min(1) })
const taskResponse = z.object({
  content: z.object({ video_url: z.string().optional() }).nullish(),
  error: z
    .object({
      code: z.string().nullish(),
      message: z.string().nullish(),
    })
    .nullish(),
  status: z.string(),
})

const REQUEST_TIMEOUT_MS = 30_000

/** The docs' range of `execution_expires_after`: "Range: [3600, 259200]" seconds. */
const EXPIRES_AFTER_MIN_SECONDS = 3600
const EXPIRES_AFTER_MAX_SECONDS = 259_200
/**
 * `execution_expires_after` is not a seller's choice: it must equal the time
 * after which this app gives up polling (`AI_VIDEO_TIMEOUT_MS`), so the
 * provider does not keep (and bill) a task nobody waits for. The docs: "If the
 * task is not completed within this period, it is automatically terminated and
 * marked as expired." Clamped to the documented range.
 */
export const EXECUTION_EXPIRES_AFTER_SECONDS = Math.min(
  EXPIRES_AFTER_MAX_SECONDS,
  Math.max(EXPIRES_AFTER_MIN_SECONDS, Math.ceil(AI_VIDEO_TIMEOUT_MS / 1000)),
)

/** The `omni_reference_task_type` parameter exists for the 2.5 series only. */
const isV25Model = (model: string): boolean =>
  model.startsWith("dreamina-seedance-2-5")

/** The error of a refused create call: the body's `error.code` first (documented), then the HTTP status. */
async function submitRefusal(
  response: Response,
  apiKey: string,
): Promise<VideoProviderError> {
  const error = await readError(response)
  const { code } = error
  const known = providerErrorCodeOf(code)
  if (known) {
    return new VideoProviderError(known, `The video provider answered ${code}`)
  }
  if (response.status === 401 || response.status === 403) {
    return new VideoProviderError(
      "integrationUnavailable",
      "The video provider rejected the API key",
    )
  }
  if (response.status === 404) {
    // InvalidEndpointOrModel.NotFound: "does not exist or you do not have access to it".
    return new VideoProviderError(
      "videoModelNotOpen",
      "The model is not activated on this account",
      providerErrorDetail(error, apiKey),
    )
  }
  if (response.status === 429) {
    // ServerOverloaded, RateLimitExceeded.*, ...: try again later.
    return new VideoProviderError("rateLimited", "The video provider is busy")
  }
  return new VideoProviderError(
    "videoRejected",
    `The video provider refused the request (${response.status}${code ? ` ${code}` : ""})`,
    providerErrorDetail(error, apiKey),
  )
}

/** HTTP answers that say "ask again later" (request timeout, too early), whatever the provider. */
const TRY_AGAIN_STATUSES = new Set([408, 425])

/**
 * A non-5xx error answer to a poll. Waiting is right only for what may pass:
 * a rate limit or overload (429 without a limit/quota code), a request
 * timeout or "too early" (408, 425), or the key itself being rejected (it keeps the task, so the job waits up to
 * `AI_VIDEO_UNAUTHORIZED_MAX_MS`). Any other documented code, including a
 * 401/403 that is not an authentication code (overdue account, model not
 * activated, no access), ends the job at once with its own code.
 */
async function pollRefusal(
  response: Response,
  apiKey: string,
): Promise<VideoPollResult> {
  const error = await readError(response)
  const { code } = error
  const errorCode = providerErrorCodeOf(code)
  if (errorCode) {
    return { errorCode, reason: code ?? "", status: "failed" }
  }
  if (response.status === 429 || TRY_AGAIN_STATUSES.has(response.status)) {
    return { status: "pending" }
  }
  if (
    (response.status === 401 || response.status === 403) &&
    isAuthRejection(code)
  ) {
    return { status: "pending", unauthorized: true }
  }
  return {
    detail: providerErrorDetail(error, apiKey),
    reason: code ?? `http${response.status}`,
    status: "failed",
  }
}

export function createSeedanceProvider(props: {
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
      watermark,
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
      let response: Response
      try {
        response = await doFetch(
          `${props.baseUrl}/contents/generations/tasks`,
          {
            body: JSON.stringify({
              content: [
                { text: prompt, type: "text" },
                ...(imageUrl
                  ? [
                      {
                        image_url: { url: imageUrl },
                        role: "first_frame",
                        type: "image_url",
                      },
                    ]
                  : []),
                // Reference-to-video: "Set `role` to `reference_image` for every reference image".
                ...referenceImageUrls.map((url) => ({
                  image_url: { url },
                  role: "reference_image",
                  type: "image_url",
                })),
              ],
              duration: seconds,
              execution_expires_after: EXECUTION_EXPIRES_AFTER_SECONDS,
              generate_audio: audio,
              model: props.model,
              // "When set to `reference` ... `ratio` and `duration` have no special constraints."
              // The 2.5 series only (docs: "Supported models: Dreamina-Seedance-2.5 series").
              ...(referenceImageUrls.length > 0 && isV25Model(props.model)
                ? { omni_reference_task_type: "reference" }
                : {}),
              // With a first frame the picture sets the frame. The 2.5 series
              // "only supports `adaptive`" there; the 2.0 series also accepts a
              // ratio, but `adaptive` keeps the picture uncropped, so it is
              // sent for every model.
              ratio: imageUrl ? "adaptive" : aspect,
              resolution,
              watermark,
            }),
            headers,
            method: "POST",
            signal: withTimeout(signal),
          },
        )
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
          `${props.baseUrl}/contents/generations/tasks/${encodeURIComponent(taskId)}`,
          { headers, method: "GET", signal: withTimeout(signal) },
        )
      } catch (err) {
        if (signal.aborted) {
          throw err
        }
        return { status: "pending" }
      }
      if (response.status >= 500) {
        return { status: "pending" }
      }
      if (!response.ok) {
        return await pollRefusal(response, props.apiKey)
      }
      const parsed = taskResponse.safeParse(
        await response.json().catch(() => null),
      )
      if (!parsed.success) {
        return { status: "pending" }
      }
      const task = parsed.data
      if (task.status === "queued" || task.status === "running") {
        return { status: "pending" }
      }
      if (task.status === "expired") {
        // Not finished within `execution_expires_after` (our own wait): the
        // same outcome as the app's timeout, so the same code.
        return {
          errorCode: "videoTimeout",
          reason: "expired",
          status: "failed",
        }
      }
      if (task.status === "succeeded") {
        const videoUrl = task.content?.video_url
        return videoUrl
          ? { status: "done", videoUrl }
          : { reason: "noVideoUrl", status: "failed" }
      }
      const error = {
        code: task.error?.code ?? null,
        message: task.error?.message ?? null,
      }
      const errorCode = providerErrorCodeOf(error.code)
      const detail = providerErrorDetail(error, props.apiKey)
      return {
        ...(errorCode ? { errorCode } : { detail }),
        // Never the raw message: it can echo a prompt or a key.
        reason: error.code ?? detail ?? task.status,
        status: "failed",
      }
    },

    async cancel({ signal, taskId }) {
      const response = await doFetch(
        `${props.baseUrl}/contents/generations/tasks/${encodeURIComponent(taskId)}`,
        { headers, method: "DELETE", signal: withTimeout(signal) },
      )
      if (!response.ok) {
        throw new Error(`The provider answered ${response.status}`)
      }
    },
  }
}
