import { uploader } from "@chatbotx.io/filesystem"

/** A stored object is larger than the reader allows. */
export class ObjectTooLargeError extends Error {
  constructor() {
    super("The stored object is larger than allowed")
    this.name = "ObjectTooLargeError"
  }
}

/**
 * The object's real size from storage (never a client-supplied `size`):
 * refuses above `max` before any byte is read.
 */
export async function assertStoredObjectSize(
  path: string,
  max: number,
): Promise<void> {
  const { ContentLength } = await uploader.headObject(path)
  if (ContentLength === undefined || ContentLength > max) {
    throw new ObjectTooLargeError()
  }
}

/**
 * Passes the bytes through and throws {@link ObjectTooLargeError} once more
 * than `max` went by: the cap that holds even when the object grows after the
 * size check or a header lies.
 */
export const capBytes = (max: number) =>
  async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    let total = 0
    for await (const chunk of source) {
      total += chunk.length
      if (total > max) {
        throw new ObjectTooLargeError()
      }
      yield chunk
    }
  }

/** The whole object in memory, at most `max` bytes (checked before and while reading). */
export async function readCappedObject(
  path: string,
  max: number,
): Promise<Buffer> {
  await assertStoredObjectSize(path, max)
  const { stream } = await uploader.getObjectStream(path)
  const chunks: Buffer[] = []
  for await (const chunk of capBytes(max)(stream)) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
