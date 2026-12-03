import { pipeline, type Readable, Transform } from "node:stream"

export type ByteGuardViolation = "tooLarge" | "tooShort"

export class ByteGuardError extends Error {
  readonly violation: ByteGuardViolation

  constructor(violation: ByteGuardViolation, expectedBytes: number) {
    super(
      violation === "tooLarge"
        ? `The stored object is larger than the ${expectedBytes} bytes it was verified at`
        : `The stored object ended before the ${expectedBytes} bytes it was verified at`,
    )
    this.name = "ByteGuardError"
    this.violation = violation
  }
}

export type ByteGuard = {
  /** The source's bytes, passed through chunk by chunk; it errors on a violation. */
  content: Readable
  /** True once reading the source failed by itself (a storage error), so the body sent was incomplete. A source torn down because the consumer gave up is not a failure. */
  sourceFailed: () => boolean
  /** Set once the stream went over or ended short of `expectedBytes`. */
  violation: () => ByteGuardViolation | undefined
}

/**
 * Counts the bytes of `source` without buffering them. A stream that goes over
 * `expectedBytes`, or ends short of it, is aborted with a `ByteGuardError`: the
 * object was verified at that size, so any other length means it changed or the
 * read broke, and the upload must not go on as if it were whole. Back-pressure
 * is the stream's own, so memory stays at one chunk whatever the size. The
 * violation is also kept in a variable, because the HTTP client wraps the error
 * the body stream raises.
 */
export const guardStreamBytes = (
  source: Readable,
  expectedBytes: number,
): ByteGuard => {
  let seenBytes = 0
  let violation: ByteGuardViolation | undefined
  let hasSourceFailed = false
  const content = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      seenBytes += chunk.length
      if (seenBytes > expectedBytes) {
        violation = "tooLarge"
        callback(new ByteGuardError(violation, expectedBytes))
        return
      }
      callback(null, chunk)
    },
    flush(callback) {
      if (seenBytes < expectedBytes) {
        violation = "tooShort"
        callback(new ByteGuardError(violation, expectedBytes))
        return
      }
      callback()
    },
  })
  // Registered before the pipeline, so on a read failure `content` is still
  // alive when this runs. Once `content` is destroyed the consumer gave up (the
  // destination answered or timed out) and the pipeline is tearing the source
  // down: that error is the abort coming back, not a storage failure.
  source.once("error", () => {
    if (!content.destroyed) {
      hasSourceFailed = true
    }
  })
  // A source error destroys `content` with it, so the consumer sees the failure;
  // the callback has nothing left to do.
  pipeline(source, content, () => undefined)
  return {
    content,
    violation: () => violation,
    sourceFailed: () => hasSourceFailed,
  }
}
