import { isAbsolute } from "node:path"
import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import {
  DEFAULT_SLIDESHOW_VIDEO_ASPECT,
  SLIDESHOW_VIDEO_FRAMES,
  type SlideshowVideoAspect,
} from "@chatbotx.io/utils/post-video-format"

/** How long one scene fades into the next. */
/** ffmpeg reads only local files: a playlist or concat file cannot pull in a URL or another file. */
export const LOCAL_FILES_ONLY = ["-protocol_whitelist", "file"]

export const TRANSITION_SECONDS = 0.4
const VIDEO_FPS = 30
const AUDIO_RATE = 44_100

export class VideoRenderError extends Error {
  readonly code:
    | "videoTooLong"
    | "videoRenderFailed"
    | "videoUnsupportedOnServer"

  constructor(code: VideoRenderError["code"], message: string) {
    super(message)
    this.name = "VideoRenderError"
    this.code = code
  }
}

export type FfmpegScene = {
  framePath: string
  seconds: number
  /** A scene without voice-over gets silence, so the video always has one audio track. */
  audioPath: string | null
  /**
   * The same picture with the sentence drawn on it, shown over `framePath`
   * while the voice speaks (`voiceSeconds` from the start of the scene).
   */
  caption?: { framePath: string; voiceSeconds: number }
  /** Above 1, the voice-over is played this much faster so it fits the scene (`voiceTempo`) instead of being cut. */
  audioTempo?: number
}

/**
 * The ffmpeg argument array for one slideshow (never a command string). Every
 * path must be absolute, so none can start with `-` (read as an option) or name
 * a protocol (`http:`), whatever its name.
 */
export function buildFfmpegArgs(props: {
  scenes: readonly FfmpegScene[]
  outPath: string
  aspect?: SlideshowVideoAspect
  /** Crossfade between scenes; `false` cuts. */
  transitions?: boolean
}): string[] {
  const { height, width } =
    SLIDESHOW_VIDEO_FRAMES[props.aspect ?? DEFAULT_SLIDESHOW_VIDEO_ASPECT]
  const total = props.scenes.reduce((sum, scene) => sum + scene.seconds, 0)
  // POST_STUDIO_MAX_VIDEO_SECONDS, 60 by default: the same limit `getStatus` reports.
  const { maxVideoSeconds } = postAiLimits()
  if (total > maxVideoSeconds) {
    throw new VideoRenderError(
      "videoTooLong",
      `video of ${total.toFixed(1)}s exceeds ${maxVideoSeconds}s`,
    )
  }
  const paths = [
    props.outPath,
    ...props.scenes.flatMap((scene) => [
      scene.framePath,
      ...(scene.caption ? [scene.caption.framePath] : []),
      ...(scene.audioPath ? [scene.audioPath] : []),
    ]),
  ]
  for (const path of paths) {
    if (!isAbsolute(path)) {
      throw new VideoRenderError("videoRenderFailed", "path must be absolute")
    }
  }
  // A fade is never longer than half the shortest scene.
  const fade =
    props.transitions === false || props.scenes.length < 2
      ? 0
      : Math.min(
          TRANSITION_SECONDS,
          Math.min(...props.scenes.map((scene) => scene.seconds)) / 2,
        )
  const inputs: string[] = []
  const filters: string[] = []
  const audioLabels: string[] = []
  let inputIndex = 0
  for (const [index, scene] of props.scenes.entries()) {
    // The audio of every scene stays `scene.seconds` long, so the voice never
    // moves. Each picture after the first starts `fade` earlier, fading in
    // during the silent tail of the scene before, and is shown `fade` longer.
    const lead = index === 0 ? 0 : fade
    const clipSeconds = (scene.seconds + (index === 0 ? 0 : fade)).toFixed(3)
    const picture = (framePath: string) => {
      inputs.push(
        "-loop",
        "1",
        "-framerate",
        String(VIDEO_FPS),
        "-t",
        clipSeconds,
        // The input is a file this worker wrote or imported: never a URL or a playlist.
        ...LOCAL_FILES_ONLY,
        "-i",
        framePath,
      )
      inputIndex += 1
      return inputIndex - 1
    }
    const base = picture(scene.framePath)
    let shown = `${base}:v`
    if (scene.caption) {
      const over = picture(scene.caption.framePath)
      const until = Math.min(scene.caption.voiceSeconds, scene.seconds)
      filters.push(
        `[${base}:v][${over}:v]overlay=enable='between(t,${lead.toFixed(3)},${(lead + until).toFixed(3)})'[c${index}]`,
      )
      shown = `c${index}`
    }
    filters.push(
      `[${shown}]scale=${width}:${height},setsar=1,fps=${VIDEO_FPS},format=yuv420p[v${index}]`,
    )
    const seconds = scene.seconds.toFixed(3)
    if (scene.audioPath) {
      inputs.push(...LOCAL_FILES_ONLY, "-i", scene.audioPath)
      const tempo =
        scene.audioTempo && scene.audioTempo > 1
          ? `atempo=${scene.audioTempo.toFixed(4)},`
          : ""
      filters.push(
        `[${inputIndex}:a]${tempo}aresample=${AUDIO_RATE},aformat=channel_layouts=stereo,apad=whole_dur=${seconds},atrim=0:${seconds},asetpts=PTS-STARTPTS[a${index}]`,
      )
      inputIndex += 1
    } else {
      filters.push(
        `anullsrc=r=${AUDIO_RATE}:cl=stereo,atrim=0:${seconds},asetpts=PTS-STARTPTS[a${index}]`,
      )
    }
    audioLabels.push(`[a${index}]`)
  }
  // Each crossfade starts `fade` before the next scene's voice does.
  let joined = "v0"
  let elapsed = props.scenes[0].seconds
  for (let index = 1; index < props.scenes.length; index += 1) {
    const label = index === props.scenes.length - 1 ? "v" : `x${index}`
    filters.push(
      fade > 0
        ? `[${joined}][v${index}]xfade=transition=fade:duration=${fade.toFixed(3)}:offset=${(elapsed - fade).toFixed(3)}[${label}]`
        : `[${joined}][v${index}]concat=n=2:v=1:a=0[${label}]`,
    )
    joined = label
    elapsed += props.scenes[index].seconds
  }
  if (props.scenes.length === 1) {
    filters.push("[v0]null[v]")
  }
  filters.push(
    `${audioLabels.join("")}concat=n=${props.scenes.length}:v=0:a=1[a]`,
  )
  return [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    ...inputs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(VIDEO_FPS),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    props.outPath,
  ]
}
