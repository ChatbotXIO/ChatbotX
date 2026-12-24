import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { env } from "../../env"
import { ExpectedHeavyStepError } from "./errors"

const probe = promisify(execFile)
const maximumSeconds = 30 * 60

// A seekable local input is required to measure e.g. Ogg voice notes.
// Restrict demuxers to the formats admitted by the existing audio sniffer.
export async function checkPlatformAudio(
  audio: Uint8Array,
  signal: AbortSignal,
) {
  const directory = await mkdtemp(join(tmpdir(), "platform-audio-"))
  try {
    const input = join(directory, "source")
    await writeFile(input, audio, { signal })
    const { stdout } = await probe(
      env.FFPROBE_PATH,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "wav,mp3,ogg,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,aac",
        "-select_streams",
        "a:0",
        "-show_entries",
        "format=duration",
        "-of",
        "default=nw=1:nk=1",
        input,
      ],
      { signal, timeout: 10_000, maxBuffer: 4096 },
    )
    const duration = Number(stdout.trim())
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new ExpectedHeavyStepError("Unknown audio duration")
    }
    if (duration > maximumSeconds) {
      throw new AiPlatformError("requestTooLarge")
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof AiPlatformError) {
      throw error
    }
    throw new ExpectedHeavyStepError("Cannot verify AI Platform audio duration")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
