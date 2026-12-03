import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import { FILE_UPLOAD_TIMEOUT_MS } from "../constants"
import {
  type MetaBusinessAgentCredentials,
  type MetaBusinessAgentRequest,
  metaBusinessAgentClient,
} from "../lib/http-client"
import { type KnowledgeFile, knowledgeFileSchema } from "../schemas"

const encoder = new TextEncoder()
const CRLF = "\r\n"
/** What a quoted `filename` may not contain (WHATWG form encoding). */
const QUOTED_ESCAPES: Readonly<Record<string, string>> = {
  '"': "%22",
  "\r": "%0D",
  "\n": "%0A",
}
const QUOTED_UNSAFE = /["\r\n]/g

export type UploadKnowledgeFileInput = {
  /** Includes the extension; Meta matches it against the content. */
  fileName: string
  /** Exact byte length of `content`; sent as `Content-Length`. */
  sizeBytes: number
  /** Consumed once, never buffered whole. */
  content: Readable
  /** Defaults to 10 minutes. */
  timeoutMs?: number
}

const quoted = (value: string): string =>
  value.replace(QUOTED_UNSAFE, (char) => QUOTED_ESCAPES[char] ?? char)

const fieldHead = (boundary: string, disposition: string): string =>
  `--${boundary}${CRLF}Content-Disposition: form-data; ${disposition}${CRLF}`

/** Everything before the file bytes: the `file_name` field and the `file` part header. */
const multipartPreamble = (boundary: string, fileName: string): Uint8Array =>
  encoder.encode(
    `${fieldHead(boundary, 'name="file_name"')}${CRLF}${fileName}${CRLF}` +
      `${fieldHead(boundary, `name="file"; filename="${quoted(fileName)}"`)}` +
      `Content-Type: application/octet-stream${CRLF}${CRLF}`,
  )

const multipartEpilogue = (boundary: string): Uint8Array =>
  encoder.encode(`${CRLF}--${boundary}--${CRLF}`)

async function* multipartChunks(
  preamble: Uint8Array,
  content: Readable,
  epilogue: Uint8Array,
): AsyncGenerator<Uint8Array> {
  yield preamble
  for await (const chunk of content) {
    yield chunk
  }
  yield epilogue
}

/**
 * `POST agent_config/files` as a streamed multipart body: the file is piped
 * through, so memory stays at one chunk whatever its size. Node-only (it takes a
 * Node stream): never import it from `index.ts`, `api.ts` or anything the
 * builder router reaches; only a worker does.
 *
 * A failure follows the vendor exception contract. A 400 (type or content
 * mismatch) is final. A 429, or a connection that was never made, was not
 * applied. A 409 (duplicate name), a timeout, a dropped connection or a 5xx may
 * already have stored the file: the caller lists files for the transport name
 * to reconcile and never treats these as final or sends the file again.
 */
export const uploadKnowledgeFile = (
  credentials: MetaBusinessAgentCredentials,
  {
    fileName,
    sizeBytes,
    content,
    timeoutMs = FILE_UPLOAD_TIMEOUT_MS,
  }: UploadKnowledgeFileInput,
): Promise<KnowledgeFile> => {
  const boundary = `----chatbotx${randomUUID()}`
  const preamble = multipartPreamble(boundary, fileName)
  const epilogue = multipartEpilogue(boundary)
  // Node's web stream and the DOM `BodyInit` are the same object at runtime;
  // their declarations disagree when a consumer compiles with other type libs.
  const body = Readable.toWeb(
    Readable.from(multipartChunks(preamble, content, epilogue)),
  ) as unknown as NonNullable<MetaBusinessAgentRequest["body"]>

  return metaBusinessAgentClient.request(knowledgeFileSchema, {
    ...credentials,
    method: "post",
    path: "agent_config/files",
    body,
    duplex: "half",
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "Content-Length": String(
        preamble.byteLength + sizeBytes + epilogue.byteLength,
      ),
    },
    timeoutMs,
  })
}
