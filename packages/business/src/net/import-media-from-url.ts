import { request as httpRequest, type IncomingHttpHeaders } from "node:http"
import { request as httpsRequest } from "node:https"
import { isIPv6 } from "node:net"
import { type Readable, Transform } from "node:stream"
import { uploader } from "@chatbotx.io/filesystem"
import { createUpload } from "@chatbotx.io/filesystem/node-upload"
import {
  contentMatchesDeclaredType,
  MEDIA_SIGNATURE_HEAD_BYTES,
} from "../media/media-signature"
import {
  type ImportedMediaFile,
  MediaImportRefusedError,
  type MediaUrlImporter,
} from "../social-post/media-url-importer"
import { checkSsrfSafety } from "./ssrf-guard"

/** The app's own logger, passed in: this module is shared by the builder and the worker. */
export type MediaImportLogger = {
  warn: (fields: { err: unknown }, message: string) => void
}

/**
 * Node-only: it opens sockets with `node:https`, so it is registered from the
 * process entry points (the builder's route handlers, the worker's post-studio start) and never imported from the
 * Edge-traced router graph (AGENTS.md invariant 25).
 */

const MAX_REDIRECT_HOPS = 5
const REDIRECT_STATUS_MIN = 300
const REDIRECT_STATUS_MAX = 399
const OK_STATUS = 200
const TOO_MANY_REQUESTS = 429
const SERVER_ERROR_MIN = 500
const USER_AGENT = "ChatbotX-media-import/1.0"
const ACCEPT = "image/*,video/*"
const IPV4_FAMILY = 4
const IPV6_FAMILY = 6

const refused = (message: string, retryable = false): MediaImportRefusedError =>
  new MediaImportRefusedError(message, { retryable })

const HEAD_BYTES = MEDIA_SIGNATURE_HEAD_BYTES

type PinnedResponse = {
  headers: IncomingHttpHeaders
  statusCode: number
  stream: Readable
}

/**
 * A `net` lookup that answers with the vetted addresses and never asks DNS.
 * The socket is therefore opened to an address the SSRF guard approved for this
 * URL, while TLS (SNI, certificate name) and the `Host` header keep using the
 * URL's own host name. Handles both lookup call shapes (`all: true` and not).
 */
export const pinnedLookup =
  (addresses: readonly string[]) =>
  (
    _hostname: string,
    options: { all?: boolean },
    callback: (
      error: Error | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void,
  ): void => {
    const entries = addresses.map((address) => ({
      address,
      family: isIPv6(address) ? IPV6_FAMILY : IPV4_FAMILY,
    }))
    const [first] = entries
    if (!first) {
      callback(new Error("no vetted address"), "")
      return
    }
    if (options.all) {
      callback(null, entries)
      return
    }
    callback(null, first.address, first.family)
  }

/** One GET whose socket connects only to `addresses`. */
const pinnedGet = (
  url: URL,
  addresses: readonly string[],
  signal: AbortSignal,
): Promise<PinnedResponse> =>
  new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest
    const request = send(
      url,
      {
        agent: false,
        headers: { accept: ACCEPT, "user-agent": USER_AGENT },
        lookup: pinnedLookup(addresses),
        method: "GET",
        signal,
      },
      (response) =>
        resolve({
          headers: response.headers,
          statusCode: response.statusCode ?? 0,
          stream: response,
        }),
    )
    request.on("error", reject)
    request.end()
  })

const baseMimeType = (value: string | undefined): string =>
  (value ?? "").split(";")[0]?.trim().toLowerCase() ?? ""

/** Holds back the first bytes until `verify` has seen them, then passes everything on. */
const headChecked = (verify: (head: Buffer) => boolean): Transform => {
  let head = Buffer.alloc(0)
  let checked = false
  const check = (done: (error?: Error | null) => void): boolean => {
    checked = true
    if (verify(head)) {
      return true
    }
    done(refused("The file is not the type it claims to be"))
    return false
  }
  return new Transform({
    flush(done) {
      if (checked) {
        done()
        return
      }
      // A body shorter than the head: check what there is.
      if (check(done)) {
        done(null, head)
      }
    },
    transform(chunk: Buffer, _encoding, done) {
      if (checked) {
        done(null, chunk)
        return
      }
      head = Buffer.concat([head, chunk])
      if (head.length < HEAD_BYTES) {
        done()
        return
      }
      if (check(done)) {
        done(null, head)
      }
    },
  })
}

/** Counts bytes and fails the pipeline the moment `maxBytes` is crossed. */
const limitedTo = (maxBytes: number): Transform => {
  let total = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length
      if (total > maxBytes) {
        done(
          refused("The file is larger than the size allowed for URL imports"),
        )
        return
      }
      done(null, chunk)
    },
  })
}

const fileNameOf = (url: URL): string => {
  const last = url.pathname.split("/").pop() ?? ""
  try {
    return decodeURIComponent(last) || "file"
  } catch {
    return "file"
  }
}

const discard = (stream: Readable): void => {
  stream.destroy()
}

export const createMediaUrlImporter =
  (logger: MediaImportLogger): MediaUrlImporter =>
  async (input) => {
    let current = input.url
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      // Vetted and requested as one step, per hop: the addresses that passed the
      // guard are the only ones the socket may reach.
      const verdict = await checkSsrfSafety(current)
      if (verdict.unsafe) {
        // A name that could not be looked up now may be next time.
        throw refused(
          "The provided URL is not allowed",
          verdict.reason === "lookupFailed",
        )
      }
      const url = new URL(current)
      let response: Awaited<ReturnType<typeof pinnedGet>>
      try {
        response = await pinnedGet(url, verdict.resolvedIps, input.signal)
      } catch {
        throw refused(
          input.signal.aborted
            ? "Downloading the file timed out"
            : "The file could not be downloaded",
          true,
        )
      }

      if (
        response.statusCode >= REDIRECT_STATUS_MIN &&
        response.statusCode <= REDIRECT_STATUS_MAX
      ) {
        discard(response.stream)
        const location = response.headers.location
        if (!location) {
          throw refused("The URL redirects without saying where")
        }
        try {
          current = new URL(location, url).toString()
        } catch {
          throw refused("The URL redirects to an invalid address")
        }
        continue
      }
      if (response.statusCode !== OK_STATUS) {
        discard(response.stream)
        throw refused(
          `Downloading the file failed with status ${response.statusCode}`,
          response.statusCode === TOO_MANY_REQUESTS ||
            response.statusCode >= SERVER_ERROR_MIN,
        )
      }

      const mimeType = baseMimeType(response.headers["content-type"])
      if (!input.allowedMimeTypes.includes(mimeType)) {
        discard(response.stream)
        throw refused("The URL is not an image or video this network accepts")
      }
      const declared = Number.parseInt(
        response.headers["content-length"] ?? "0",
        10,
      )
      if (Number.isFinite(declared) && declared > input.maxBytes) {
        discard(response.stream)
        throw refused(
          "The file is larger than the size allowed for URL imports",
        )
      }

      const storedMimeType = input.storeMimeType ?? mimeType
      const upload = createUpload(input.path, { contentType: storedMimeType })
      let size = 0
      const counted = limitedTo(input.maxBytes)
      counted.on("data", (chunk: Buffer) => {
        size += chunk.length
      })
      try {
        response.stream.on("error", (error) => counted.destroy(error))
        // The bytes decide, not the `Content-Type` the host chose to send.
        const head = headChecked(
          input.verifyHead ??
            ((bytes) => contentMatchesDeclaredType(mimeType, bytes)),
        )
        head.on("error", (error) => counted.destroy(error))
        response.stream.pipe(head).pipe(counted).pipe(upload.stream)
        counted.on("error", (error) => upload.stream.destroy(error))
        await upload.done
      } catch (error) {
        // Stop reading at once: a refused body (wrong signature, too large)
        // must not keep the socket until the request's deadline.
        response.stream.destroy()
        await uploader
          .deleteObject(input.path)
          .catch((cleanupError: unknown) => {
            logger.warn(
              { err: cleanupError },
              "failed to drop an aborted media import",
            )
          })
        if (error instanceof MediaImportRefusedError) {
          throw error
        }
        throw input.signal.aborted
          ? refused("Downloading the file timed out", true)
          : refused("The file could not be downloaded", true)
      }

      const imported: ImportedMediaFile = {
        height: null,
        mimeType: storedMimeType,
        name: fileNameOf(url),
        size,
        width: null,
      }
      return imported
    }
    throw refused("The URL redirects too many times")
  }
