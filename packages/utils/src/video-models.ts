/**
 * The AI video models a workspace can use and what each can do. The server
 * checks a request against this table before it spends anything, and
 * `getStatus` shows only the choices it allows. Checked against the official
 * BytePlus ModelArk documentation on 2026-12-05
 * (https://docs.byteplus.com/docs/en/modelark/seedance-2-5.md), and the
 * EvoLink models against theirs on 2026-12-16 (`packages/ai/src/server/video/evolink.ts`).
 */

/**
 * Who sold the key of a connected Seedance account: BytePlus ModelArk itself,
 * or EvoLink, a reseller of the same 2.0 models (its own API, models under its
 * own ids, a smaller first payment). Stored with the key (`auth.vendor`): a key
 * only works at the one that issued it, and must never be sent to the other.
 */
export const SEEDANCE_VENDORS = ["byteplus", "evolink"] as const
export type SeedanceVendor = (typeof SEEDANCE_VENDORS)[number]
export const SEEDANCE_VENDOR_LABELS: Record<SeedanceVendor, string> = {
  byteplus: "BytePlus",
  evolink: "EvoLink",
}

/** The API hosts. Constants of the server, never user input: the API key is sent to them. */
export const SEEDANCE_BASE_URLS: Record<SeedanceVendor, string> = {
  byteplus: "https://ark.ap-southeast.bytepluses.com/api/v3",
  evolink: "https://api.evolink.ai/v1",
}

/** The vendor of a stored key; one saved before there was a choice is BytePlus's. */
export const seedanceVendorOfAuth = (auth: unknown): SeedanceVendor =>
  typeof auth === "object" &&
  auth !== null &&
  "vendor" in auth &&
  auth.vendor === "evolink"
    ? "evolink"
    : "byteplus"

const RATIOS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] as const

/**
 * The `resolution` values offered. The create-task API also names `4k`; it is
 * left out on purpose: every library video is normalized to at most 1920x1080
 * (`apps/worker/src/media-normalize/rules.ts`), so a paid 4K result would
 * always be downscaled.
 */
export const AI_VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"] as const
export type AiVideoResolution = (typeof AI_VIDEO_RESOLUTIONS)[number]

/** The cheapest one every model makes: a seller pays more only by choosing it. */
export const AI_VIDEO_DEFAULT_RESOLUTION: AiVideoResolution = "480p"
/** The docs' default: `watermark` "Default false". */
export const AI_VIDEO_DEFAULT_WATERMARK = false

/**
 * What the create-task docs allow for a first-frame picture: "Aspect ratio
 * (width/height): [0.4, 2.5]", "Width and height (px): [300, 6000]", "Single
 * image must be less than 30 MB" (a base64 data URL is accepted under the same
 * limit; the whole request body must stay under 64 MB).
 */
export const AI_VIDEO_START_IMAGE = {
  maxBytes: 30 * 1024 * 1024,
  maxRatio: 2.5,
  maxSide: 6000,
  minRatio: 0.4,
  minSide: 300,
  /** Formats the docs list (heic and heif for the 2.0 series and later, which is every model here). */
  formats: ["jpeg", "png", "webp", "bmp", "tiff", "gif", "heic", "heif"],
} as const

/**
 * Why a picture cannot be the first frame, or `null`. `bytes` is the file's
 * size; `width` and `height` are its pixels.
 */
export const aiVideoStartImageRefusalOf = (image: {
  bytes: number
  height: number
  width: number
}): string | null => {
  const limit = AI_VIDEO_START_IMAGE
  if (image.bytes >= limit.maxBytes) {
    return "The start picture must be smaller than 30 MB."
  }
  if (
    Math.min(image.width, image.height) < limit.minSide ||
    Math.max(image.width, image.height) > limit.maxSide
  ) {
    return `The start picture must be ${limit.minSide} to ${limit.maxSide} pixels on each side (it is ${image.width}x${image.height}).`
  }
  const ratio = image.width / image.height
  if (ratio < limit.minRatio || ratio > limit.maxRatio) {
    return `The start picture's width divided by its height must be ${limit.minRatio} to ${limit.maxRatio} (it is ${ratio.toFixed(2)}).`
  }
  return null
}

export type VideoModelCapability = {
  /** Whether a reference image with a real person's face is accepted. The BytePlus docs say both the 2.5 and the 2.0 series refuse it. */
  acceptsRealFaces: boolean
  audio: boolean
  /** Most reference images of one reference-to-video request (docs: "Dreamina-Seedance-2.5: 0-30 reference images", "2.5-flash: 0-10 reference images", "2.0 series: reference images (0–9)"). */
  maxReferenceImages: number
  maxSeconds: number
  minSeconds: number
  ratios: readonly string[]
  /** The create-task docs list these per model; 1080p (and the API's 4k) is not offered for the flash, fast and mini models ("not currently supported"). */
  resolutions: readonly AiVideoResolution[]
  /** Whose key the model needs. */
  vendor: SeedanceVendor
  /** Whether the provider can stamp its `AI Generated` watermark. */
  watermark: boolean
}

const v25: VideoModelCapability = {
  acceptsRealFaces: false,
  audio: true,
  maxReferenceImages: 30,
  maxSeconds: 30,
  minSeconds: 4,
  ratios: RATIOS,
  resolutions: AI_VIDEO_RESOLUTIONS,
  vendor: "byteplus",
  watermark: true,
}
const v25Flash: VideoModelCapability = {
  ...v25,
  maxReferenceImages: 10,
  resolutions: ["480p", "720p"],
}
const v20: VideoModelCapability = {
  acceptsRealFaces: false,
  audio: true,
  maxReferenceImages: 9,
  maxSeconds: 15,
  minSeconds: 4,
  ratios: RATIOS,
  resolutions: AI_VIDEO_RESOLUTIONS,
  vendor: "byteplus",
  watermark: true,
}
const v20Lite: VideoModelCapability = {
  ...v20,
  resolutions: ["480p", "720p"],
}
/** EvoLink sells the 2.0 series with the same ranges and no watermark option. */
const viaEvolink = { vendor: "evolink", watermark: false } as const

export const SEEDANCE_MODEL_CAPABILITIES = {
  "dreamina-seedance-2-0-260128": v20,
  "dreamina-seedance-2-0-fast-260128": v20Lite,
  "dreamina-seedance-2-0-mini-260615": v20Lite,
  "dreamina-seedance-2-5-260628": v25,
  "dreamina-seedance-2-5-flash-261115": v25Flash,
  "seedance-2.0-mini": { ...v20Lite, ...viaEvolink },
  "seedance-2.0-fast": { ...v20Lite, ...viaEvolink },
  "seedance-2.0": { ...v20, ...viaEvolink },
} as const satisfies Record<string, VideoModelCapability>

/** The most reference images any model takes (the 2.5 series); a request is checked against its own model. */
export const SEEDANCE_MAX_REFERENCE_IMAGES = 30

export type SeedanceModelId = keyof typeof SEEDANCE_MODEL_CAPABILITIES

/** The model used until the seller picks one; EvoLink's is its cheapest. */
export const SEEDANCE_DEFAULT_MODELS: Record<SeedanceVendor, SeedanceModelId> =
  {
    byteplus: "dreamina-seedance-2-0-260128",
    evolink: "seedance-2.0-mini",
  }

export const isSeedanceModel = (model: string): model is SeedanceModelId =>
  Object.hasOwn(SEEDANCE_MODEL_CAPABILITIES, model)

/** The vendor a model belongs to, or `null` for an unknown model. */
export const seedanceVendorOfModel = (model: string): SeedanceVendor | null =>
  isSeedanceModel(model) ? SEEDANCE_MODEL_CAPABILITIES[model].vendor : null

/** The models a key of `vendor` can use. */
export const seedanceModelsOf = (vendor: SeedanceVendor): string[] =>
  Object.keys(SEEDANCE_MODEL_CAPABILITIES).filter(
    (model) => seedanceVendorOfModel(model) === vendor,
  )

/** The lengths the app offers (cheapest first); the model's own range may be wider. */
export const AI_VIDEO_SECOND_CHOICES = [5, 8, 10] as const

/** Why an AI video cannot be made now, for a screen to word in its own language (`reason` is English for API agents). */
export const AI_VIDEO_REASON_CODES = [
  "notConnected",
  "off",
  "unavailable",
] as const
export type AiVideoReasonCode = (typeof AI_VIDEO_REASON_CODES)[number]

/**
 * Why AI video cannot be made now for a workspace, before any request is
 * looked at: turned off on this server (`perDay` 0), or no usable video
 * provider connected. `null` when it can.
 */
export const aiVideoBlockOf = (props: {
  connected: boolean
  perDay: number
}): Exclude<AiVideoReasonCode, "unavailable"> | null => {
  if (props.perDay === 0) {
    return "off"
  }
  return props.connected ? null : "notConnected"
}

/** What one AI video request asks of a model. */
export type AiVideoRequest = {
  aspect: string
  audio: boolean
  /** A first-frame picture is sent: the video follows its shape, so the ratio is not checked. */
  hasImage: boolean
  /** Reference images of a reference-to-video request; never together with a first-frame picture. */
  referenceImageCount: number
  resolution: string
  seconds: number
}

/**
 * Why `model` cannot make `request` (unknown model, seconds out of its range,
 * a ratio it does not offer, audio it cannot make), or `null`. The one check
 * the server runs before it spends anything and again before it submits.
 */
export const aiVideoRefusalOf = (
  model: string,
  request: AiVideoRequest,
): string | null => {
  if (!isSeedanceModel(model)) {
    return `The video model ${model} is unknown.`
  }
  const capability: VideoModelCapability = SEEDANCE_MODEL_CAPABILITIES[model]
  if (
    request.seconds < capability.minSeconds ||
    request.seconds > capability.maxSeconds
  ) {
    return `${model} makes ${capability.minSeconds} to ${capability.maxSeconds} seconds.`
  }
  if (!(request.hasImage || capability.ratios.includes(request.aspect))) {
    return `${model} does not support the ratio ${request.aspect}.`
  }
  // Docs: first-frame, first-and-last-frame and omni reference-to-video "are mutually exclusive and cannot be combined".
  if (request.referenceImageCount > 0 && request.hasImage) {
    return "A video starts from one picture or follows reference images, not both."
  }
  if (request.referenceImageCount > capability.maxReferenceImages) {
    return `${model} takes at most ${capability.maxReferenceImages} reference images.`
  }
  if (request.audio && !capability.audio) {
    return `${model} makes no audio.`
  }
  return aiVideoResolutionRefusalOf(model, request.resolution)
}

/** Why `model` cannot make `resolution` (unknown model or a resolution it lacks), or `null`. Also checks a seller's saved default. */
export const aiVideoResolutionRefusalOf = (
  model: string,
  resolution: string,
): string | null => {
  if (!isSeedanceModel(model)) {
    return `The video model ${model} is unknown.`
  }
  const { resolutions }: VideoModelCapability =
    SEEDANCE_MODEL_CAPABILITIES[model]
  return resolutions.some((value) => value === resolution)
    ? null
    : `${model} makes ${resolutions.join(", ")} (not ${resolution}).`
}
