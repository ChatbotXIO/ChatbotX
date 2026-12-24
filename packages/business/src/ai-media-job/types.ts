import type {
  AiMediaJobKind,
  AiMediaJobProgress,
  AiMediaJobStatus,
  CarouselSlide,
} from "@chatbotx.io/database/partials"
import type { PostImageStyle } from "@chatbotx.io/utils/post-studio-catalog"
import type { SlideshowVideoAspect } from "@chatbotx.io/utils/post-video-format"
import type { AiVideoResolution } from "@chatbotx.io/utils/video-models"

export type CreateMediaJobProps = {
  workspaceId: string
  /** The member who asked, or null for an API token (it has no user; `createdBy` is an FK to `User`). */
  actorId: string | null
  /**
   * A draft post to attach the finished files to (`attachFinishedMediaToDraft`
   * reads it from the job's input). Set by `createDraftPost`; the public
   * `createMedia` does not offer it.
   */
  attachToSocialPostId?: string
  /**
   * The destination whose page profile (what it sells, its voice) the image
   * prompt is written from. Set by `createDraftPost` (its first destination);
   * the public `createMedia` has none.
   */
  publishDestinationId?: string
} & (
  | {
      kind: "image"
      prompt?: string
      /** The look to draw it in; omitted leaves it to the AI. */
      /** Extra hints the prompt writer folds in; ignored when `prompt` is set. */
      direction?: string
      /** The post's language (a BCP-47 code): the picture's description is written in it; omitted: the page's. */
      language?: string
      style?: PostImageStyle
      text: string
      aspect: "1:1" | "4:5" | "9:16"
    }
  | {
      kind: "video"
      /** A scene's picture: a library file, or a public `url` imported for free before the job starts. */
      scenes: { text: string; mediaFileId: string | null; url?: string }[]
      voice: boolean
      /** The voice for this video; the workspace's saved voice when omitted. */
      voiceName?: string
      /** The frame shape. */
      aspect: SlideshowVideoAspect
      /** Show each sentence as a caption timed to its voice-over. */
      captions: boolean
      /** Fade between scenes. */
      transitions: boolean
      /** The post's language (a BCP-47 code), for the pictures the AI draws for scenes without one. */
      language?: string
    }
  | {
      kind: "aiVideo"
      /** The shot description (what `writeVideoPrompt` wrote, as the seller edited it). */
      prompt: string
      /** The first frame: a library image of this workspace, or none. */
      startMediaFileId: string | null
      /** Instead of `startMediaFileId`: a public image address (a product picture), imported for free before the job starts. */
      startImageUrl?: string
      /** Reference-to-video: library images the video follows. Exclusive with a start image. */
      referenceMediaFileIds?: string[]
      /** Reference images by public address, imported for free before the job starts (stored as library ids in `referenceMediaFileIds`). */
      referenceImageUrls?: string[]
      seconds: number
      /** Ignored when there is a start image (the picture sets the frame). */
      aspect: string
      audio: boolean
      /** The output resolution; `create` fills the default in and checks it against the model, so a stored job always has it. */
      resolution?: AiVideoResolution
      /** The video model the seller confirmed the cost for; `create` fills it from the integration, so the worker submits exactly it even if the integration's model changes while the job waits. */
      model?: string
      /** Whether the provider stamps its watermark; `create` fills the default in. */
      watermark?: boolean
      /** The seller agreed that the video is charged to their provider account. Anything but `true` is 422. */
      confirmedCost: boolean
    }
  | {
      kind: "carousel"
      /** A slide's background: a library file, a public `url` imported for free, or neither for an AI image. */
      slides: (CarouselSlide & { mediaFileId: string | null; url?: string })[]
      /** The post's language (a BCP-47 code), for the backgrounds the AI draws for slides without one. */
      language?: string
    }
)

/** The request without who sent it: what a worker reads from `AiMediaJob.input`. */
export type MediaJobRequest = DistributiveOmit<
  CreateMediaJobProps,
  "workspaceId" | "actorId"
>

/** The AI and voice a video's voice-over reads with (`provider` is the integration id). */
export type StoredSpeech = {
  /** Present only for jobs billed through AI Platform. */
  platform?: {
    ownerId: string
    tenantId: string
    provider: "openai"
    providerModelId: string
    free: boolean
  }
  model: string
  provider: string
  /** Absent when the choice has no voice (an ElevenLabs list that could not be loaded). */
  voice?: string
}

/** The stored request: every scene picture is a library file id (a `url` was imported). */
export type StoredMediaJobRequest = DistributiveOmit<
  MediaJobRequest,
  "scenes" | "slides" | "startImageUrl" | "referenceImageUrls"
> & {
  /**
   * The hash of what the caller asked (every job `create` makes): a repeat with
   * the same key is told from a new request by it, not by the fields the server
   * adds (library ids made from urls, saved defaults, `speech`).
   */
  askedHash?: string
  /**
   * A voiced slideshow video only: the speech the voice-over uses, fixed when
   * the job is made so a choice changed while it waits (or a provider
   * connected since) never changes what is paid for. `null`: no provider could
   * read then.
   */
  speech?: StoredSpeech | null
  /** Library files made from scene urls: copies for this job, deleted with it. */
  importedFileIds?: string[]
  scenes?: { text: string; mediaFileId: string | null }[]
  slides?: (CarouselSlide & { mediaFileId: string | null })[]
}
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

export type AiMediaJobResource = {
  id: string
  kind: AiMediaJobKind
  status: AiMediaJobStatus
  progress: AiMediaJobProgress
  /** Library file ids, in order, once the job is `ready`. */
  resultFileIds: string[]
  /** The finished files themselves (`resultFileIds`, in order), so a caller needs no second lookup. */
  resultFiles: {
    aiGenerated: boolean
    id: string
    mimeType: string
    name: string
    url: string
  }[]
  errorCode: string | null
  /** The provider's own words for an error our codes do not name (a failed AI video), else null. */
  errorDetail: string | null
}

export type CreateMediaProps = CreateMediaJobProps & {
  caller: string
  idempotencyKey?: string
}
