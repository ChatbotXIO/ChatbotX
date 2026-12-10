import { execFile } from "node:child_process"
import { open } from "node:fs/promises"
import { join } from "node:path"
import {
  detectMediaType,
  MEDIA_SIGNATURE_HEAD_BYTES,
} from "@chatbotx.io/business/media/media-signature"
import { runFfmpeg } from "../post-studio/video/render-video"
import { buildRemuxArgs, buildTranscodeArgs } from "./ffmpeg-args"
import { probeVideoFile } from "./probe"
import {
  containerForDetectedType,
  decideVideo,
  displayedSize,
  type NormalizeFailureReason,
  targetFps,
  targetVideoSize,
  type VideoProbe,
} from "./rules"

/** ffmpeg was killed for running longer than its limit. */
export class NormalizeTimeoutError extends Error {
  constructor() {
    super("ffmpeg ran longer than its limit")
  }
}

export type NormalizeVideoResult =
  | { action: "skip"; probe: VideoProbe }
  | { action: "refuse"; reason: NormalizeFailureReason }
  | {
      action: "converted"
      /** The file written, and what ffprobe reads from it. */
      output: string
      probe: VideoProbe
    }

/**
 * Whether this ffmpeg build can tone-map HDR (`zscale`, from libzimg). Throws
 * when ffmpeg could not list its filters (missing, timed out): that is no
 * answer, not a "no".
 */
export async function ffmpegHasZscale(
  ffmpegPath: string,
  signal: AbortSignal,
): Promise<boolean> {
  const result = await runFfmpegWithOutput(
    ffmpegPath,
    ["-hide_banner", "-filters"],
    signal,
  )
  if (result.code !== 0) {
    throw new Error("ffmpeg could not list its filters")
  }
  return result.stdout.includes(" zscale ")
}

/** min(30 min, max(5 min, 2x the video's length)). */
export const normalizeTimeoutMs = (durationMs: number | null): number =>
  Math.min(30 * 60_000, Math.max(5 * 60_000, 2 * (durationMs ?? 0)))

async function runFfmpegWithOutput(
  ffmpegPath: string,
  args: string[],
  signal: AbortSignal,
): Promise<{ code: number | null; stdout: string }> {
  return await new Promise((resolve) => {
    execFile(
      ffmpegPath,
      args,
      { maxBuffer: 4 * 1024 * 1024, signal },
      (error, stdout) => {
        resolve({ code: error ? 1 : 0, stdout: String(stdout) })
      },
    )
  })
}

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, "r")
  try {
    const head = Buffer.alloc(MEDIA_SIGNATURE_HEAD_BYTES)
    await handle.read(head, 0, head.length, 0)
    return head
  } finally {
    await handle.close()
  }
}

/**
 * Checks `input` against the networks' video rules and writes a compliant mp4
 * into `workDir` when it is not one (a remux when only the container is wrong).
 * Throws when ffprobe cannot read the file or ffmpeg fails.
 */
export async function normalizeVideoFile(props: {
  canToneMap: boolean
  ffmpegPath: string
  ffprobePath: string
  input: string
  /** How long ffmpeg may run, from the video's length. */
  timeoutMs: (durationMs: number | null) => number
  workDir: string
}): Promise<NormalizeVideoResult> {
  const container = containerForDetectedType(
    detectMediaType(await readHead(props.input)),
  )
  // Not a video container this module reads: refused before ffmpeg sees it.
  if (!container) {
    return { action: "refuse", reason: "unreadable" }
  }
  const probe = await probeVideoFile(props.ffprobePath, props.input, container)
  const decision = decideVideo(probe, { canToneMap: props.canToneMap })
  if (decision.action === "skip") {
    return { action: "skip", probe }
  }
  if (decision.action === "refuse") {
    return { action: "refuse", reason: decision.reason }
  }
  const output = join(props.workDir, "normalized.mp4")
  const args =
    decision.action === "remux"
      ? buildRemuxArgs({
          demuxer: container.demuxer,
          input: props.input,
          output,
        })
      : buildTranscodeArgs({
          demuxer: container.demuxer,
          fps: targetFps(probe.video?.avgFps ?? 0),
          hdr: decision.hdr,
          input: props.input,
          output,
          size: targetVideoSize(
            displayedSize(probe.video ?? { height: 0, rotation: 0, width: 0 }),
          ),
        })
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(),
    props.timeoutMs(probe.durationMs),
  )
  const result = await runFfmpeg(
    props.ffmpegPath,
    args,
    timeout.signal,
  ).finally(() => clearTimeout(timer))
  if (timeout.signal.aborted) {
    throw new NormalizeTimeoutError()
  }
  if (result.code !== 0) {
    throw new Error(
      `ffmpeg failed (${result.code}): ${result.stderr.slice(-500)}`,
    )
  }
  return {
    action: "converted",
    output,
    probe: await probeVideoFile(props.ffprobePath, output, {
      demuxer: "mov",
      isMp4: true,
    }),
  }
}
