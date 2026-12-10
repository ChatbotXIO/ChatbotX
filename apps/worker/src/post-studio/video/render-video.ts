import { type ChildProcess, spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SlideshowVideoAspect } from "@chatbotx.io/utils/post-video-format"
import {
  sceneDurationSeconds,
  voiceTempo,
} from "@chatbotx.io/utils/post-video-timing"
import {
  buildFfmpegArgs,
  type FfmpegScene,
  LOCAL_FILES_ONLY,
  VideoRenderError,
} from "./ffmpeg-args"

/** A render that runs longer than this is a stuck process, not a slow one. */
const RENDER_TIMEOUT_MS = 5 * 60_000
const STDERR_TAIL_CHARS = 2000
const CLOCK = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g

export type RenderScene = {
  /** The PNG of the scene (the size of the video's `aspect`), with its sentence drawn on it. */
  frame: Buffer
  /**
   * The same picture without the sentence. With a voice-over the sentence is
   * shown only while it is spoken; without one (or when absent) `frame` is
   * shown for the whole scene.
   */
  plainFrame?: Buffer
  text: string
  /** The scene's voice-over, or `null` for a silent scene. */
  audio: Buffer | null
}

export type Finished = {
  code: number | null
  stderr: string
  spawnFailed: boolean
}

/** Runs `ffmpeg`; the process is killed when `signal` aborts, and the promise settles only after it is gone. */
export function runFfmpeg(
  ffmpegPath: string,
  args: string[],
  signal: AbortSignal,
): Promise<Finished> {
  return new Promise((resolve) => {
    let stderr = ""
    let child: ChildProcess
    try {
      child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] })
    } catch {
      resolve({ code: null, stderr, spawnFailed: true })
      return
    }
    const kill = () => child.kill("SIGKILL")
    signal.addEventListener("abort", kill, { once: true })
    if (signal.aborted) {
      kill()
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS)
    })
    child.on("error", () => {
      signal.removeEventListener("abort", kill)
      resolve({ code: null, stderr, spawnFailed: true })
    })
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill)
      resolve({ code, stderr, spawnFailed: false })
    })
  })
}

const unsupported = () =>
  new VideoRenderError("videoUnsupportedOnServer", "ffmpeg cannot be started")

/** Throws `videoUnsupportedOnServer` when `ffmpegPath` cannot be started: found out before any paid work. */
export async function assertFfmpegAvailable(
  ffmpegPath: string,
  signal: AbortSignal,
): Promise<void> {
  const result = await runFfmpeg(ffmpegPath, ["-version"], signal)
  if (result.spawnFailed || result.code !== 0) {
    throw unsupported()
  }
}

/** How long an audio file plays, read by decoding it to nowhere (no ffprobe needed). */
async function audioSeconds(
  ffmpegPath: string,
  path: string,
  signal: AbortSignal,
): Promise<number> {
  const result = await runFfmpeg(
    ffmpegPath,
    [
      "-hide_banner",
      "-nostdin",
      ...LOCAL_FILES_ONLY,
      "-i",
      path,
      "-f",
      "null",
      "-",
    ],
    signal,
  )
  const last = [...result.stderr.matchAll(CLOCK)].at(-1)
  if (result.code !== 0 || !last) {
    throw new VideoRenderError("videoRenderFailed", "cannot read audio length")
  }
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])
}

/**
 * Renders the scenes to one MP4 and returns its bytes. Everything the render
 * writes sits in one temporary folder made here (names are fixed, never taken
 * from the input), and the folder is removed on every path: success, failure
 * and abort (the ffmpeg process is killed first).
 */
export async function renderVideo(props: {
  scenes: readonly RenderScene[]
  aspect?: SlideshowVideoAspect
  /** Crossfade between scenes (default true). */
  transitions?: boolean
  ffmpegPath: string
  signal: AbortSignal
  /** Defaults to {@link RENDER_TIMEOUT_MS}; a parameter so a test can make it short. */
  timeoutMs?: number
}): Promise<{ video: Buffer; seconds: number }> {
  const dir = await mkdtemp(join(tmpdir(), "post-video-"))
  const signal = AbortSignal.any([
    props.signal,
    AbortSignal.timeout(props.timeoutMs ?? RENDER_TIMEOUT_MS),
  ])
  try {
    const outPath = join(dir, "out.mp4")
    const files = await Promise.all(
      props.scenes.map(async (scene, index) => {
        const framePath = join(dir, `frame-${index}.png`)
        await writeFile(framePath, scene.frame)
        const plainPath = scene.plainFrame
          ? join(dir, `plain-${index}.png`)
          : null
        if (scene.plainFrame && plainPath) {
          await writeFile(plainPath, scene.plainFrame)
        }
        const audioPath = scene.audio ? join(dir, `voice-${index}.mp3`) : null
        if (scene.audio && audioPath) {
          await writeFile(audioPath, scene.audio)
        }
        return { framePath, plainPath, audioPath }
      }),
    )
    const scenes: FfmpegScene[] = []
    for (const [index, scene] of props.scenes.entries()) {
      const { audioPath, framePath, plainPath } = files[index]
      const spokenSeconds = audioPath
        ? await audioSeconds(props.ffmpegPath, audioPath, signal)
        : null
      // A voice longer than the longest scene is sped up to fit, never cut.
      const audioTempo = spokenSeconds === null ? 1 : voiceTempo(spokenSeconds)
      const voiceSeconds =
        spokenSeconds === null ? null : spokenSeconds / audioTempo
      scenes.push({
        // The sentence is timed to the voice: the plain picture is the base
        // and the captioned one shows over it while the voice speaks.
        ...(voiceSeconds !== null && plainPath
          ? {
              caption: { framePath, voiceSeconds },
              framePath: plainPath,
            }
          : { framePath }),
        audioPath,
        ...(audioTempo > 1 ? { audioTempo } : {}),
        seconds: sceneDurationSeconds({ text: scene.text, voiceSeconds }),
      })
    }
    const args = buildFfmpegArgs({
      aspect: props.aspect,
      outPath,
      scenes,
      transitions: props.transitions,
    })
    const result = await runFfmpeg(props.ffmpegPath, args, signal)
    // The job's own abort (canceled, claim lost) is not a failure of the
    // render; the timeout is, and is an expected one (not `internalError`).
    if (props.signal.aborted) {
      throw props.signal.reason
    }
    if (signal.aborted) {
      throw new VideoRenderError("videoRenderFailed", "render timed out")
    }
    if (result.spawnFailed) {
      throw unsupported()
    }
    if (result.code !== 0) {
      throw new VideoRenderError(
        "videoRenderFailed",
        `ffmpeg exited with ${result.code}: ${result.stderr}`,
      )
    }
    return {
      video: await readFile(outPath),
      seconds: scenes.reduce((sum, scene) => sum + scene.seconds, 0),
    }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
