/**
 * What normalization decides, as pure functions.
 * The limits are the networks' (Instagram Reels, TikTok, Facebook Reels and photos).
 */

export const VIDEO_MIN_FPS = 24
export const VIDEO_MAX_FPS = 60
export const VIDEO_LONG_SIDE_MAX = 1920
export const VIDEO_SHORT_SIDE_MAX = 1080
/** r_frame_rate and avg_frame_rate may differ by this share and still count as constant. */
const CONSTANT_FPS_TOLERANCE = 0.02
const AAC_MAX_SAMPLE_RATE = 48_000
const AAC_MAX_CHANNELS = 2
const HDR_TRANSFERS: ReadonlySet<string> = new Set([
  "smpte2084",
  "arib-std-b67",
])

/** A file over this is refused without being read (the worker would spend minutes on it). */
export const MAX_SOURCE_BYTES = 1024 * 1024 * 1024
/** Instagram Reels: "Duration: 15 mins maximum". */
export const MAX_SOURCE_DURATION_MS = 15 * 60_000

export const IMAGE_LONG_SIDE_MAX = 1440
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024
export const PNG_MAX_BYTES = 1024 * 1024

export type VideoStreamInfo = {
  avgFps: number
  colorTransfer: string | null
  codec: string
  height: number
  pixFmt: string | null
  /** Degrees the player turns the picture (0, 90, 180, 270). */
  rotation: number
  rFps: number
  width: number
}

export type AudioStreamInfo = {
  channels: number
  codec: string
  sampleRate: number
}

export type VideoProbe = {
  audio: AudioStreamInfo | null
  durationMs: number | null
  /** Whether the container is an mp4 whose `moov` comes before `mdat`. */
  fastStartMp4: boolean
  /** Whether the container is mp4/mov-family (what `-f mp4` remuxes). */
  isMp4Container: boolean
  size: number
  video: VideoStreamInfo | null
}

export type VideoDecision =
  | { action: "skip" }
  | { action: "remux" }
  | { action: "transcode"; hdr: boolean }
  | { action: "refuse"; reason: NormalizeFailureReason }

/** The only demuxers an upload may be read with (ffmpeg's names for mp4/mov and webm). */
export type VideoDemuxer = "matroska" | "mov"

/** What the file's bytes say it is: the demuxer to read it with, and whether it is an mp4 (not a QuickTime .mov). */
export type VideoContainer = { demuxer: VideoDemuxer; isMp4: boolean }

/** The container for a type the signature check found in the file's bytes; `null` for anything else (a playlist, a text file). */
export const containerForDetectedType = (
  detected: string | null,
): VideoContainer | null => {
  if (detected === "video/mp4") {
    return { demuxer: "mov", isMp4: true }
  }
  if (detected === "video/quicktime") {
    return { demuxer: "mov", isMp4: false }
  }
  return detected === "video/webm"
    ? { demuxer: "matroska", isMp4: false }
    : null
}

export type NormalizeFailureReason =
  | "unreadable"
  | "noVideoStream"
  | "tooLarge"
  | "tooLong"
  | "hdrUnsupported"
  | "processingFailed"
  | "timeout"

/** Reasons a retry cannot fix; the others may be retried by the seller. */
export const PERMANENT_FAILURE_REASONS: ReadonlySet<NormalizeFailureReason> =
  new Set([
    "unreadable",
    "noVideoStream",
    "tooLarge",
    "tooLong",
    "hdrUnsupported",
  ])

export const isRetryableFailure = (reason: string): boolean =>
  !PERMANENT_FAILURE_REASONS.has(reason as NormalizeFailureReason)

/** Size of the picture as a viewer sees it (the rotation applied). */
export const displayedSize = (
  video: Pick<VideoStreamInfo, "height" | "rotation" | "width">,
): { height: number; width: number } =>
  video.rotation % 180 === 0
    ? { height: video.height, width: video.width }
    : { height: video.width, width: video.height }

const evenDown = (value: number): number => Math.max(2, value - (value % 2))

/**
 * The size a transcode produces, from the picture as a viewer sees it: short
 * side <= 1080 AND long side <= 1920, the aspect kept, never upscaled, even
 * numbers (h264 yuv420p needs them).
 */
export const targetVideoSize = (displayed: {
  height: number
  width: number
}): { height: number; width: number } => {
  const longSide = Math.max(displayed.width, displayed.height)
  const shortSide = Math.min(displayed.width, displayed.height)
  const scale = Math.min(
    1,
    VIDEO_LONG_SIDE_MAX / longSide,
    VIDEO_SHORT_SIDE_MAX / shortSide,
  )
  return {
    height: evenDown(Math.floor(displayed.height * scale)),
    width: evenDown(Math.floor(displayed.width * scale)),
  }
}

const isHdr = (video: VideoStreamInfo): boolean =>
  video.colorTransfer !== null && HDR_TRANSFERS.has(video.colorTransfer)

const isConstantFps = (video: VideoStreamInfo): boolean =>
  video.avgFps > 0 &&
  Math.abs(video.rFps - video.avgFps) / video.avgFps <= CONSTANT_FPS_TOLERANCE

const streamsAreCompliant = (probe: VideoProbe, video: VideoStreamInfo) => {
  const { height, width } = displayedSize(video)
  const longSide = Math.max(width, height)
  const shortSide = Math.min(width, height)
  const audioOk =
    probe.audio === null ||
    (probe.audio.codec === "aac" &&
      probe.audio.sampleRate <= AAC_MAX_SAMPLE_RATE &&
      probe.audio.channels <= AAC_MAX_CHANNELS)
  return (
    video.codec === "h264" &&
    video.pixFmt === "yuv420p" &&
    !isHdr(video) &&
    video.avgFps >= VIDEO_MIN_FPS &&
    video.avgFps <= VIDEO_MAX_FPS &&
    isConstantFps(video) &&
    longSide <= VIDEO_LONG_SIDE_MAX &&
    shortSide <= VIDEO_SHORT_SIDE_MAX &&
    audioOk
  )
}

/**
 * Skip only when every network rule already holds; remux when only the
 * container or faststart is wrong; otherwise transcode. `canToneMap` is whether
 * this ffmpeg has `zscale`: without it an HDR source is refused.
 */
export function decideVideo(
  probe: VideoProbe,
  options: { canToneMap: boolean },
): VideoDecision {
  const { video } = probe
  if (!video) {
    return { action: "refuse", reason: "noVideoStream" }
  }
  if (probe.size > MAX_SOURCE_BYTES) {
    return { action: "refuse", reason: "tooLarge" }
  }
  if (probe.durationMs !== null && probe.durationMs > MAX_SOURCE_DURATION_MS) {
    return { action: "refuse", reason: "tooLong" }
  }
  if (isHdr(video)) {
    return options.canToneMap
      ? { action: "transcode", hdr: true }
      : { action: "refuse", reason: "hdrUnsupported" }
  }
  if (!streamsAreCompliant(probe, video)) {
    return { action: "transcode", hdr: false }
  }
  return probe.isMp4Container && probe.fastStartMp4
    ? { action: "skip" }
    : { action: "remux" }
}

/** The constant frame rate a transcode produces: the source clamped to 24-60, and over 60 becomes 30. */
export const targetFps = (avgFps: number): number => {
  if (!(avgFps > 0)) {
    return 30
  }
  if (avgFps > VIDEO_MAX_FPS) {
    return 30
  }
  return Math.min(VIDEO_MAX_FPS, Math.max(VIDEO_MIN_FPS, Math.round(avgFps)))
}

export type ImageFacts = {
  hasTransparency: boolean
  height: number
  mimeType: string
  size: number
  width: number
}

export type ImageDecision =
  | { action: "skip" }
  | { action: "transcode"; keepPng: boolean }

const JPEG_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/jpg"])

/**
 * Transcode when the file is over 4 MB, wider than 1440 (long side), not
 * jpeg/png, or a PNG over 1 MB. The re-encode keeps a source it cannot improve
 * (an animation, an undecodable file). PNG stays PNG only with real
 * transparency and within 1 MB; a larger transparent PNG becomes a JPEG.
 */
export function decideImage(facts: ImageFacts): ImageDecision {
  const isPng = facts.mimeType === "image/png"
  const isJpeg = JPEG_TYPES.has(facts.mimeType)
  const longSide = Math.max(facts.width, facts.height)
  const needs =
    facts.size > IMAGE_MAX_BYTES ||
    longSide > IMAGE_LONG_SIDE_MAX ||
    !(isPng || isJpeg) ||
    (isPng && facts.size > PNG_MAX_BYTES)
  if (!needs) {
    return { action: "skip" }
  }
  return {
    action: "transcode",
    keepPng: isPng && facts.hasTransparency && facts.size <= PNG_MAX_BYTES,
  }
}
