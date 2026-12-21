import { LOCAL_FILES_ONLY } from "../shared/ffmpeg"
import type { VideoDemuxer } from "./rules"

/** Input options for an untrusted upload: local files only, and only the demuxer its bytes were checked to be. */
const untrustedInput = (demuxer: VideoDemuxer, input: string): string[] => [
  "-nostdin",
  ...LOCAL_FILES_ONLY,
  "-f",
  demuxer,
  "-i",
  input,
]

const HDR_TO_SDR_FILTER =
  "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
const GOP_SECONDS = 2
/**
 * One thread each to decode, filter and encode: less CPU and memory, because
 * the process shares its container with the heavy queue. The three stages run
 * side by side, so this lowers ffmpeg's CPU use but is not a one-core limit.
 */
const THREADS = "1"
/** x264's default preset takes a 4K video close to `normalizeTimeoutMs` on one thread. */
const PRESET = "veryfast"
const AUDIO_BITRATE = "128k"
const AUDIO_SAMPLE_RATE = "48000"

/** Re-encodes to what Instagram, TikTok and Facebook accept: h264 high, yuv420p, constant fps, `size` (see `targetVideoSize`), AAC stereo, `moov` first. */
export function buildTranscodeArgs(props: {
  demuxer: VideoDemuxer
  fps: number
  hdr: boolean
  input: string
  output: string
  /** The output picture size, already fitted to the networks' limits. */
  size: { height: number; width: number }
}): string[] {
  const filters = [
    // ffmpeg applies the source's rotation itself before the filters run.
    `scale=${props.size.width}:${props.size.height}`,
    // After the scale: tone mapping works on float frames, too big at 4K.
    ...(props.hdr ? [HDR_TO_SDR_FILTER] : []),
    `fps=${props.fps}`,
    "format=yuv420p",
  ]
  return [
    "-y",
    "-hide_banner",
    "-filter_threads",
    THREADS,
    "-threads",
    THREADS,
    ...untrustedInput(props.demuxer, props.input),
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-preset",
    PRESET,
    "-profile:v",
    "high",
    "-crf",
    "23",
    "-maxrate",
    "8M",
    "-bufsize",
    "16M",
    "-g",
    String(GOP_SECONDS * props.fps),
    "-sc_threshold",
    "0",
    "-x264-params",
    "open-gop=0",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    AUDIO_BITRATE,
    "-ar",
    AUDIO_SAMPLE_RATE,
    "-ac",
    "2",
    "-map_metadata",
    "-1",
    "-movflags",
    "+faststart",
    "-threads",
    THREADS,
    "-f",
    "mp4",
    props.output,
  ]
}

/** Only the container (or `moov` position) was wrong: copy the streams into a fast-start mp4. */
export function buildRemuxArgs(props: {
  demuxer: VideoDemuxer
  input: string
  output: string
}): string[] {
  return [
    "-y",
    "-hide_banner",
    ...untrustedInput(props.demuxer, props.input),
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    props.output,
  ]
}

export const buildProbeArgs = (
  demuxer: VideoDemuxer,
  input: string,
): string[] => [
  ...LOCAL_FILES_ONLY,
  "-f",
  demuxer,
  "-v",
  "error",
  "-print_format",
  "json",
  "-show_format",
  "-show_streams",
  input,
]
