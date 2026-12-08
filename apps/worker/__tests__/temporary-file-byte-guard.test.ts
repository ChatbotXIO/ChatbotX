import { Readable } from "node:stream"
import { describe, expect, test } from "vitest"
import {
  ByteGuardError,
  guardStreamBytes,
} from "../src/temporary-file/byte-guard"

const chunksOf = (...sizes: number[]): Readable =>
  Readable.from(sizes.map((size) => Buffer.alloc(size, 1)))

const drain = async (stream: Readable): Promise<number> => {
  let total = 0
  for await (const chunk of stream) {
    total += (chunk as Buffer).length
  }
  return total
}

describe("guardStreamBytes", () => {
  test("passes a stream of exactly the expected size through unchanged", async () => {
    const guard = guardStreamBytes(chunksOf(40, 40, 20), 100)

    expect(await drain(guard.content)).toBe(100)
    expect(guard.violation()).toBeUndefined()
  })

  test("aborts a stream that goes over the size it was verified at", async () => {
    const guard = guardStreamBytes(chunksOf(60, 60), 100)

    await expect(drain(guard.content)).rejects.toMatchObject({
      name: "ByteGuardError",
      violation: "tooLarge",
    })
    expect(guard.violation()).toBe("tooLarge")
  })

  test("aborts a stream that ends short", async () => {
    const guard = guardStreamBytes(chunksOf(40, 40), 100)

    await expect(drain(guard.content)).rejects.toBeInstanceOf(ByteGuardError)
    expect(guard.violation()).toBe("tooShort")
  })

  test("a read error of the source reaches the consumer", async () => {
    const source = new Readable({
      read() {
        this.destroy(new Error("connection reset"))
      },
    })
    const guard = guardStreamBytes(source, 100)

    await expect(drain(guard.content)).rejects.toThrow("connection reset")
    expect(guard.violation()).toBeUndefined()
    expect(guard.sourceFailed()).toBe(true)
  })

  test("a source torn down because the consumer gave up is not a source failure", async () => {
    const source = new Readable({
      read() {
        // Never produces: the consumer gives up first.
      },
    })
    const guard = guardStreamBytes(source, 100)

    // The destination timed out and the HTTP client cancelled the body.
    guard.content.destroy(new Error("body cancelled"))
    guard.content.on("error", () => undefined)
    await new Promise((resolve) => setImmediate(resolve))

    expect(source.destroyed).toBe(true)
    expect(guard.sourceFailed()).toBe(false)
  })

  test("a clean stream is not a source failure", async () => {
    const guard = guardStreamBytes(chunksOf(100), 100)

    await drain(guard.content)

    expect(guard.sourceFailed()).toBe(false)
  })

  test("never buffers: a slow consumer holds the producer back instead of the file filling memory", async () => {
    const totalChunks = 2000
    const chunkBytes = 64 * 1024
    let produced = 0
    const source = Readable.from(
      (function* () {
        for (let index = 0; index < totalChunks; index += 1) {
          produced += 1
          yield Buffer.alloc(chunkBytes, 1)
        }
      })(),
    )
    const guard = guardStreamBytes(source, totalChunks * chunkBytes)

    // Read a few chunks, then stop consuming and let the event loop settle.
    let consumed = 0
    for await (const _chunk of guard.content) {
      consumed += 1
      if (consumed === 3) {
        break
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))

    // Only the streams' own high-water marks are in flight, not the 125 MB file.
    expect(produced).toBeLessThan(100)
    expect(produced).toBeLessThan(totalChunks)
  })
})
