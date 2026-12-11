import { execFile } from "node:child_process"
import { open } from "node:fs/promises"
import { buildProbeArgs } from "./ffmpeg-args"
import type {
  AudioStreamInfo,
  VideoContainer,
  VideoDemuxer,
  VideoProbe,
  VideoStreamInfo,
} from "./rules"

type RawStream = {
  avg_frame_rate?: string
  channels?: number
  codec_name?: string
  codec_type?: string
  color_transfer?: string
  height?: number
  pix_fmt?: string
  r_frame_rate?: string
  sample_rate?: string
  side_data_list?: { rotation?: number }[]
  tags?: { rotate?: string }
  width?: number
}

type RawProbe = {
  format?: { duration?: string; format_name?: string; size?: string }
  streams?: RawStream[]
}

const PROBE_TIMEOUT_MS = 60_000
const MAX_PROBE_OUTPUT_BYTES = 8 * 1024 * 1024
/** Bytes of the file head scanned for the top-level boxes (a `moov` after a large `mdat` is not near the head). */
const BOX_HEADER_BYTES = 16

/** "30000/1001" → 29.97; 0 when it is "0/0" or unreadable. */
export function parseRate(rate: string | undefined): number {
  const [num, den] = (rate ?? "").split("/").map(Number)
  return num && den ? num / den : 0
}

/** The turn (0/90/180/270, clockwise) the player applies, from the display matrix or the old `rotate` tag. */
export function readRotation(stream: RawStream): number {
  const fromMatrix = stream.side_data_list?.find(
    (data) => typeof data.rotation === "number",
  )?.rotation
  const raw = fromMatrix ?? Number(stream.tags?.rotate ?? 0)
  // The display matrix is counter-clockwise; only whether it is a quarter turn matters here.
  return (((Math.round(raw / 90) * 90) % 360) + 360) % 360
}

function toVideo(stream: RawStream): VideoStreamInfo {
  return {
    avgFps: parseRate(stream.avg_frame_rate),
    codec: stream.codec_name ?? "",
    colorTransfer: stream.color_transfer ?? null,
    height: stream.height ?? 0,
    pixFmt: stream.pix_fmt ?? null,
    rFps: parseRate(stream.r_frame_rate),
    rotation: readRotation(stream),
    width: stream.width ?? 0,
  }
}

function toAudio(stream: RawStream): AudioStreamInfo {
  return {
    channels: stream.channels ?? 0,
    codec: stream.codec_name ?? "",
    sampleRate: Number(stream.sample_rate ?? 0),
  }
}

/** Whether `moov` comes before `mdat` in the top-level boxes of an mp4/mov file. */
export async function isFastStart(path: string): Promise<boolean> {
  const handle = await open(path, "r")
  try {
    const { size } = await handle.stat()
    const header = Buffer.alloc(BOX_HEADER_BYTES)
    let offset = 0
    while (offset + 8 <= size) {
      await handle.read(header, 0, BOX_HEADER_BYTES, offset)
      const type = header.toString("latin1", 4, 8)
      if (type === "moov") {
        return true
      }
      if (type === "mdat") {
        return false
      }
      let boxSize = header.readUInt32BE(0)
      if (boxSize === 1) {
        boxSize = Number(header.readBigUInt64BE(8))
      } else if (boxSize === 0) {
        return false
      }
      if (boxSize < 8) {
        return false
      }
      offset += boxSize
    }
    return false
  } finally {
    await handle.close()
  }
}

export function parseProbe(
  raw: RawProbe,
  extra: { fastStartMp4: boolean; isMp4Container: boolean },
): VideoProbe {
  const videoStream = raw.streams?.find(
    (stream) =>
      stream.codec_type === "video" &&
      // A cover picture inside an mp4/mp3 is a video stream with one frame.
      parseRate(stream.avg_frame_rate) > 0,
  )
  const audioStream = raw.streams?.find(
    (stream) => stream.codec_type === "audio",
  )
  const duration = Number(raw.format?.duration)
  return {
    audio: audioStream ? toAudio(audioStream) : null,
    durationMs: Number.isFinite(duration) ? Math.round(duration * 1000) : null,
    fastStartMp4: extra.fastStartMp4,
    isMp4Container: extra.isMp4Container,
    size: Number(raw.format?.size ?? 0),
    video: videoStream ? toVideo(videoStream) : null,
  }
}

/** ffprobe ran and could not read the file: the file's own fault (not a missing binary or a timeout). */
export class UnreadableMediaError extends Error {}

export function runFfprobe(
  ffprobePath: string,
  demuxer: VideoDemuxer,
  input: string,
): Promise<RawProbe> {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath,
      buildProbeArgs(demuxer, input),
      { maxBuffer: MAX_PROBE_OUTPUT_BYTES, timeout: PROBE_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          // Only ffprobe exiting with its own error code blames the file. A
          // signal (timeout, out of memory), an output overflow or a spawn
          // failure is the machine's: it is thrown as is and retried.
          const exitedOnItsOwn =
            typeof error.code === "number" && error.signal == null
          reject(
            exitedOnItsOwn
              ? new UnreadableMediaError("ffprobe could not read the file")
              : error,
          )
          return
        }
        try {
          resolve(JSON.parse(stdout) as RawProbe)
        } catch {
          reject(new UnreadableMediaError("ffprobe answered with no JSON"))
        }
      },
    )
  })
}

/** Probes a local file; throws when ffprobe cannot read it. */
export async function probeVideoFile(
  ffprobePath: string,
  input: string,
  container: VideoContainer,
): Promise<VideoProbe> {
  const raw = await runFfprobe(ffprobePath, container.demuxer, input)
  return parseProbe(raw, {
    fastStartMp4: container.isMp4 && (await isFastStart(input)),
    isMp4Container: container.isMp4,
  })
}
