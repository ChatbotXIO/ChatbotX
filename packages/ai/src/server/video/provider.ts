/**
 * What the worker and the service know about a video generation provider.
 * Neither names a vendor: `resolveVideoProvider` (`./providers.ts`) is the one
 * place that builds an adapter.
 */
export type VideoGenerationProvider = {
  /** Starts a paid job. Throws {@link VideoProviderError}; `resultUnknown` means the provider may have it. */
  submit(props: {
    aspect: string
    audio: boolean
    /** The first frame: a public address, or a `data:image/<format>;base64,...` URL when the file is not publicly reachable. */
    imageUrl: string | null
    prompt: string
    /** Reference images (reference-to-video), each an address or a data URL; empty with a first frame (the two modes are exclusive). */
    referenceImageUrls: string[]
    /** The output resolution, one the model allows (`SEEDANCE_MODEL_CAPABILITIES`). */
    resolution: string
    seconds: number
    signal: AbortSignal
    watermark: boolean
  }): Promise<{ taskId: string }>
  /** Never throws for a temporary problem (rate limit, network, 5xx, a rejected key): that is `pending`. */
  poll(props: { signal: AbortSignal; taskId: string }): Promise<VideoPollResult>
  /** Best effort: asks the provider to drop a task (it only works while the task still waits). Throws when the provider did not accept it; the caller logs and goes on. */
  cancel(props: { signal: AbortSignal; taskId: string }): Promise<void>
}

export type VideoPollResult =
  | {
      status: "pending"
      /** The provider rejected the key on this poll: keep waiting (the render may still bill), but it says why if the wait ends. */
      unauthorized?: true
    }
  | { status: "done"; videoUrl: string }
  | {
      status: "failed"
      reason: string
      /** Set when the provider's error code says why; the job stores it, else `videoFailed`. */
      errorCode?: VideoProviderErrorCode
      /** The provider's own `code: message` when its code is not one we name (see `providerErrorDetail`). */
      detail?: string
    }

/** The `errorCode` a failed AI video job stores (the UI maps each to words). */
export type VideoProviderErrorCode =
  | "integrationUnavailable"
  | "rateLimited"
  | "resultUnknown"
  | "videoAccountOverdue"
  | "videoContentRejected"
  | "videoModelNotOpen"
  | "videoOptionUnsupported"
  | "videoQuotaExceeded"
  | "videoRealFaceRejected"
  | "videoRejected"
  | "videoTimeout"

export class VideoProviderError extends Error {
  readonly code: VideoProviderErrorCode
  /** The provider's own `code: message` for an error our codes do not name, safe to show. */
  readonly detail?: string

  constructor(code: VideoProviderErrorCode, message: string, detail?: string) {
    super(message)
    this.name = "VideoProviderError"
    this.code = code
    this.detail = detail
  }
}
