import { zstdDecompressSync } from "node:zlib"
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

/** The batch file the phone uploaded; the link needs no credentials. */
export const downloadBatchFile = async (url: string): Promise<Uint8Array> => {
  if (!url.startsWith("https://")) {
    throw new Error("Zalo sync batch link is not https")
  }
  let lastError: unknown
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      })
      if (!response.ok) {
        throw new Error(`Zalo sync batch download failed: ${response.status}`)
      }
      const length = Number(response.headers.get("content-length") ?? 0)
      if (length > MAX_BATCH_BYTES) {
        throw new Error("Zalo sync batch is too large")
      }
      const body = new Uint8Array(await response.arrayBuffer())
      if (body.byteLength > MAX_BATCH_BYTES) {
        throw new Error("Zalo sync batch is too large")
      }
      return body
    } catch (error) {
      lastError = error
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
