import { type ChildProcess, spawn } from "node:child_process"

/** ffmpeg reads only local files: a playlist or concat file cannot pull in a URL or another file. */
export const LOCAL_FILES_ONLY = ["-protocol_whitelist", "file"]

const STDERR_TAIL_CHARS = 2000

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
