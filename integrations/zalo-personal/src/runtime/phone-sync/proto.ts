// biome-ignore-all lint/suspicious/noBitwiseOperators: protobuf varints and field tags are bit-packed
/**
 * Decoders for the two protobuf payloads of a Zalo phone sync (the
 * `Sync2.Conversation` and `Sync2.Message` schemas of Zalo Web). Only the
 * fields the import uses are read; unknown fields are skipped.
 */

type Field = { number: number; wireType: number; value: bigint | Uint8Array }

const textDecoder = new TextDecoder()

const readVarint = (
  bytes: Uint8Array,
  start: number,
): { value: bigint; next: number } => {
  let value = 0n
  let shift = 0n
  let position = start
  while (position < bytes.length) {
    const byte = bytes[position] as number
    position += 1
    value |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value, next: position }
    }
    shift += 7n
  }
  throw new Error("Truncated protobuf varint")
}

const readFields = (bytes: Uint8Array): Field[] => {
  const fields: Field[] = []
  let position = 0
  while (position < bytes.length) {
    const key = readVarint(bytes, position)
    position = key.next
    const number = Number(key.value >> 3n)
    const wireType = Number(key.value & 7n)
    if (wireType === 0) {
      const varint = readVarint(bytes, position)
      position = varint.next
      fields.push({ number, wireType, value: varint.value })
    } else if (wireType === 2) {
      const length = readVarint(bytes, position)
      const end = length.next + Number(length.value)
      if (end > bytes.length) {
        throw new Error("Truncated protobuf field")
      }
      fields.push({
        number,
        wireType,
        value: bytes.subarray(length.next, end),
      })
      position = end
    } else if (wireType === 1) {
      position += 8
    } else if (wireType === 5) {
      position += 4
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`)
    }
  }
  return fields
}

class Reader {
  private readonly fields: Field[]

  constructor(bytes: Uint8Array) {
    this.fields = readFields(bytes)
  }

  private last(number: number): Field | undefined {
    return this.fields.findLast((field) => field.number === number)
  }

  string(number: number): string {
    const field = this.last(number)
    return field?.value instanceof Uint8Array
      ? textDecoder.decode(field.value)
      : ""
  }

  /** A 64-bit value as a decimal string (ids, timestamps): no precision loss. */
  uint64String(number: number): string {
    const field = this.last(number)
    if (!field) {
      return "0"
    }
    if (field.value instanceof Uint8Array) {
      // `int64String` ids may be sent as text.
      return textDecoder.decode(field.value)
    }
    return BigInt.asUintN(64, field.value).toString()
  }

  number(number: number): number {
    const field = this.last(number)
    if (!field || field.value instanceof Uint8Array) {
      return 0
    }
    return Number(BigInt.asIntN(64, field.value))
  }

  bool(number: number): boolean {
    return this.number(number) !== 0
  }

  message(number: number): Reader | null {
    const field = this.last(number)
    return field?.value instanceof Uint8Array ? new Reader(field.value) : null
  }

  messages(number: number): Reader[] {
    return this.fields
      .filter(
        (field): field is Field & { value: Uint8Array } =>
          field.number === number && field.value instanceof Uint8Array,
      )
      .map((field) => new Reader(field.value))
  }
}

export const SYNC_CONV_TYPE = { oneOne: 1, group: 2 } as const

export type SyncConversation = {
  /** The conversation's global id (not the Zalo uid). */
  convId: string
  convType: number
  respondedByMe: boolean
  lastTs: number
  lastGlobalId: string
}

export type SyncAttach = {
  type: string
  extInfo: string
  action: string
  params: string
  title: string
  href: string
  thumb: string
  description: string
  catId: number
  id: number
  childNumber: number
}

export type SyncQuote = {
  attach: string
  ownerId: string
  ts: number
  msg: string
  cliMsgType: number
  globalMsgId: string
  cliMsgId: string
}

export type SyncMessage = {
  /** The sender's global id. */
  senderId: string
  clientId: string
  msgStatus: number
  msgType: number
  timestamp: number
  globalId: string
  content: string
  attachs: SyncAttach[]
  quote: SyncQuote | null
}

export type SyncPartition = { id: string; messages: SyncMessage[] }

const readAttach = (reader: Reader): SyncAttach => ({
  type: reader.string(1),
  extInfo: reader.string(2),
  action: reader.string(3),
  params: reader.string(4),
  title: reader.string(5),
  href: reader.string(6),
  thumb: reader.string(7),
  description: reader.string(8),
  catId: reader.number(9),
  id: reader.number(10),
  childNumber: reader.number(11),
})

const readQuote = (reader: Reader): SyncQuote => ({
  attach: reader.string(1),
  ownerId: reader.string(2),
  ts: reader.number(3),
  cliMsgId: reader.uint64String(5),
  globalMsgId: reader.uint64String(6),
  msg: reader.string(7),
  cliMsgType: reader.number(8),
})

const readMessage = (reader: Reader): SyncMessage => {
  const meta = reader.message(8)
  const quote = meta?.message(4)
  return {
    senderId: reader.string(1),
    clientId: reader.uint64String(2),
    msgStatus: reader.number(3),
    msgType: reader.number(4),
    timestamp: reader.number(5),
    globalId: reader.uint64String(6),
    content: reader.string(7),
    attachs: meta?.messages(1).map(readAttach) ?? [],
    quote: quote ? readQuote(quote) : null,
  }
}

/** `Sync2.Message.SyncChunk`: partitions (`oneone/<id>`, `group/<id>`) of messages. */
export const decodeMessageChunk = (bytes: Uint8Array): SyncPartition[] =>
  new Reader(bytes).messages(2).map((partition) => ({
    id: partition.string(1),
    messages: partition.messages(2).map(readMessage),
  }))

/** `Sync2.Conversation.SyncChunk`: the phone's conversation list. */
export const decodeConversationChunk = (
  bytes: Uint8Array,
): SyncConversation[] =>
  new Reader(bytes).messages(2).map((conversation) => ({
    convId: conversation.string(1),
    convType: conversation.number(2),
    respondedByMe: conversation.bool(3),
    lastTs: conversation.number(4),
    lastGlobalId: conversation.uint64String(5),
  }))
