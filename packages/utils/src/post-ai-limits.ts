import { z } from "zod"
import { VOICED_SCENE_MAX_SECONDS } from "./post-video-timing"

/**
 * Every limit of Posts AI an operator may lower or raise, with its default and
 * bounds. The environment variables of the builder, the worker and the
 * services all spread {@link postAiLimitsEnvShape}, so a value outside its
 * bounds stops the process at startup instead of being clamped silently.
 * Provider limits and the "no two posts at one time" rule are not here: a
 * setting can only choose a lower level than those.
 */
/** The fewest scenes a slideshow video has. */
export const VIDEO_MIN_SCENES = 3

export const POST_AI_LIMIT_BOUNDS = {
  /** AI videos one workspace may start per day (0 turns AI video off). */
  aiVideosPerDay: { fallback: 10, max: 100, min: 0 },
  /** AI series (recurring AI-written posts) one workspace may have running at once. */
  aiSeriesMax: { fallback: 10, max: 50, min: 1 },
  /** Scenes of a slideshow video, at most. `fallback` is the default; `min` is the fewest a video has. */
  maxScenes: { fallback: 6, max: 12, min: VIDEO_MIN_SCENES },
  /** Seconds of a rendered video, at most. Never below the fewest scenes at their voiced length (3 x 10 s). */
  maxVideoSeconds: { fallback: 60, max: 120, min: 30 },
  /** AI text calls one workspace may make per day. */
  perDay: { fallback: 500, max: 5000, min: 1 },
  /** AI text calls one workspace may make per minute. */
  perMinute: { fallback: 30, max: 120, min: 1 },
} as const

type Bounds = { fallback: number; max: number; min: number }
const bounded = ({ fallback, max, min }: Bounds) =>
  z.coerce.number().int().min(min).max(max).default(fallback)

export const postAiLimitsEnvShape = {
  POST_AI_VIDEOS_PER_DAY: bounded(POST_AI_LIMIT_BOUNDS.aiVideosPerDay),
  POST_AI_SERIES_MAX: bounded(POST_AI_LIMIT_BOUNDS.aiSeriesMax),
  POST_AI_MAX_PER_DAY: bounded(POST_AI_LIMIT_BOUNDS.perDay),
  POST_AI_MAX_PER_MINUTE: bounded(POST_AI_LIMIT_BOUNDS.perMinute),
  POST_STUDIO_MAX_SCENES: bounded(POST_AI_LIMIT_BOUNDS.maxScenes),
  POST_STUDIO_MAX_VIDEO_SECONDS: bounded(POST_AI_LIMIT_BOUNDS.maxVideoSeconds),
  /** Renders slideshow videos (`kind: "video"`) with ffmpeg on the worker. */
  POST_STUDIO_SLIDESHOW_ENABLED: z.stringbool().default(false),
}

const postAiLimitsEnv = z.object(postAiLimitsEnvShape)

/** One number per limit of {@link POST_AI_LIMIT_BOUNDS}. */
export type PostAiLimits = {
  [Name in keyof typeof POST_AI_LIMIT_BOUNDS]: number
}

/**
 * Refuses a pair of limits that cannot both hold: a video of the most scenes,
 * each read aloud for as long as a voiced scene may last, would run past the
 * longest video. Without it a seller could make a script `createMedia` accepts
 * and the renderer then rejects after the paid speech.
 */
export const checkPostAiLimits = (limits: PostAiLimits): PostAiLimits => {
  const worstCase = limits.maxScenes * VOICED_SCENE_MAX_SECONDS
  if (worstCase > limits.maxVideoSeconds) {
    throw new Error(
      `POST_STUDIO_MAX_SCENES (${limits.maxScenes}) voiced scenes of up to ${VOICED_SCENE_MAX_SECONDS} s need ${worstCase} s, more than POST_STUDIO_MAX_VIDEO_SECONDS (${limits.maxVideoSeconds}). Lower the scenes or raise the seconds.`,
    )
  }
  return limits
}

/**
 * The limits an environment sets. Throws a `ZodError` naming the variable when
 * one is outside its bounds, or an `Error` when the pair of video limits
 * cannot hold ({@link checkPostAiLimits}); an empty value counts as unset.
 */
export const parsePostAiLimits = (
  env: Record<string, string | undefined>,
): PostAiLimits => {
  const parsed = postAiLimitsEnv.parse(
    Object.fromEntries(
      Object.keys(postAiLimitsEnvShape).map((key) => [
        key,
        env[key] === "" ? undefined : env[key],
      ]),
    ),
  )
  return checkPostAiLimits({
    aiSeriesMax: parsed.POST_AI_SERIES_MAX,
    aiVideosPerDay: parsed.POST_AI_VIDEOS_PER_DAY,
    maxScenes: parsed.POST_STUDIO_MAX_SCENES,
    maxVideoSeconds: parsed.POST_STUDIO_MAX_VIDEO_SECONDS,
    perDay: parsed.POST_AI_MAX_PER_DAY,
    perMinute: parsed.POST_AI_MAX_PER_MINUTE,
  })
}

/** `POST_STUDIO_SLIDESHOW_ENABLED` of this process; an empty value counts as unset. */
export const isSlideshowVideoEnabled = (): boolean =>
  postAiLimitsEnvShape.POST_STUDIO_SLIDESHOW_ENABLED.parse(
    process.env.POST_STUDIO_SLIDESHOW_ENABLED || undefined,
  )

let cached: { key: string; limits: PostAiLimits } | null = null

/**
 * The limits of this process, from `process.env`, parsed once: the same values
 * are read on every call until a variable changes (only tests change them).
 */
export const postAiLimits = (): PostAiLimits => {
  const key = Object.keys(postAiLimitsEnvShape)
    .map((name) => process.env[name] ?? "")
    .join("|")
  if (cached?.key !== key) {
    cached = { key, limits: parsePostAiLimits(process.env) }
  }
  return cached.limits
}
