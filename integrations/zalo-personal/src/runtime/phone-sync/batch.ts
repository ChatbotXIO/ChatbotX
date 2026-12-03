import { zstdDecompressSync } from "node:zlib"
import { guardedGet, readCapped } from "@chatbotx.io/business/net/guarded-get"
import {
  decodeConversationChunk,
  decodeMessageChunk,
  type SyncConversation,
  type SyncPartition,
} from "./proto"
import type { Zproto, ZprotoKeyPair } from "./zproto"

/** Zalo's `batchType`: the first batch of a session carries its key. */
export const SYNC_BATCH_TYPE = { message: 1, metadataEmbedded: 2 } as const

const DOWNLOAD_TIMEOUT_MS = 60_000
const DOWNLOAD_ATTEMPTS = 3
const MAX_REDIRECTS = 3
/** A batch file is a few MB at most; refuse anything far beyond that. */
const MAX_BATCH_BYTES = 200 * 1024 * 1024

/** A batch file: repeated `[uint32 little-endian length][encrypted chunk]`. */
export const splitBatchFile = (file: Uint8Array): Uint8Array[] => {
  const chunks: Uint8Array[] = []
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let position = 0
  while (position < file.byteLength) {
    if (position + 4 > file.byteLength) {
      throw new Error("Truncated Zalo sync batch")
    }
    const length = view.getUint32(position, true)
    const start = position + 4
    const end = start + length
    if (end > file.byteLength) {
      throw new Error("Truncated Zalo sync batch")
    }
    chunks.push(file.subarray(start, end))
    position = end
  }
  return chunks
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** A download that asking again will not fix: refused address, oversized. */
class BatchDownloadRefused extends Error {}

const downloadBatchOnce = async (url: string): Promise<Uint8Array> => {
  // The link comes from a socket event: go through the SSRF-vetted GET so it
  // can never reach a private address, and stop reading past the size cap.
  const { response } = await guardedGet({
    start: url,
    headers: { accept: "*/*" },
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    fail: (failure) => {
      const message = `Zalo sync batch download failed: ${failure}`
      return failure === "timeout" || failure === "unreachable"
        ? new Error(message)
        : new BatchDownloadRefused(message)
    },
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Zalo sync batch download failed: ${response.status}`)
  }
  return await readCapped(
    response,
    MAX_BATCH_BYTES,
    () => new BatchDownloadRefused("Zalo sync batch is too large"),
  )
}

/** The batch file the phone uploaded; the link needs no credentials. */
export const downloadBatchFile = async (url: string): Promise<Uint8Array> => {
  if (!url.startsWith("https://")) {
    throw new Error("Zalo sync batch link is not https")
  }
  let lastError: unknown
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await downloadBatchOnce(url)
    } catch (error) {
      lastError = error
      if (error instanceof BatchDownloadRefused) {
        break
      }
      if (attempt < DOWNLOAD_ATTEMPTS) {
        await sleep(1000 * attempt)
      }
    }
  }
  throw lastError
}

export type SyncSessionKeys = {
  identity: ZprotoKeyPair
  ephemeral: ZprotoKeyPair
}

/** Decrypts one batch's chunks, keeping the session record its first batch sets. */
export class BatchDecoder {
  private sessionRecord: Uint8Array | null = null
  private readonly zproto: Zproto
  private readonly keys: SyncSessionKeys

  constructor(zproto: Zproto, keys: SyncSessionKeys) {
    this.zproto = zproto
    this.keys = keys
  }

  get hasSessionRecord(): boolean {
    return this.sessionRecord !== null
  }

  private decryptChunk(chunk: Uint8Array, batchType: number): Uint8Array {
    if (batchType === SYNC_BATCH_TYPE.metadataEmbedded) {
      const decrypted = this.zproto.decryptMetadata({
        ciphertext: chunk,
        identity: this.keys.identity,
        ephemeralPrivate: this.keys.ephemeral.privateKey,
      })
      this.sessionRecord = decrypted.sessionRecord
      return decrypted.plaintext
    }
    if (batchType === SYNC_BATCH_TYPE.message) {
      if (!this.sessionRecord) {
        throw new Error("Zalo sync message batch arrived before its key")
      }
      return this.zproto.decryptMessage(chunk, this.sessionRecord)
    }
    throw new Error(`Unsupported Zalo sync batch type ${batchType}`)
  }

  /** Each chunk decrypted and decompressed: one protobuf payload. */
  payloads(file: Uint8Array, batchType: number): Uint8Array[] {
    return splitBatchFile(file).flatMap((chunk) => {
      const plaintext = this.decryptChunk(chunk, batchType)
      // A key-only chunk carries no data.
      return plaintext.byteLength === 0
        ? []
        : [new Uint8Array(zstdDecompressSync(plaintext))]
    })
  }

  conversations(file: Uint8Array, batchType: number): SyncConversation[] {
    return this.payloads(file, batchType).flatMap(decodeConversationChunk)
  }

  partitions(file: Uint8Array, batchType: number): SyncPartition[] {
    return this.payloads(file, batchType).flatMap(decodeMessageChunk)
  }
}
