import type { API } from "zca-js"
import type { ZaloPersonalMessagePayload } from "../../schema"
import { toPhoneSyncPayload } from "./convert"
import { resolveGlobalIds } from "./ids"
import { SYNC_CONV_TYPE, type SyncConversation } from "./proto"
import {
  NO_LIMIT,
  type PhoneSyncChannel,
  type PhoneSyncStatus,
  type PhoneSyncTimeouts,
  runPhoneSyncSession,
} from "./session"
import { loadZproto, type ZprotoKeyPair } from "./zproto"

export {
  PhoneSyncError,
  type PhoneSyncFailure,
  type PhoneSyncStatus,
} from "./session"

/** Conversations per message request: Zalo Web's own cap. */
export const PHONE_SYNC_CONVERSATIONS_PER_REQUEST = 30
/** The name the phone shows for this device. */
const DEVICE_NAME = "ChatbotX"

/** A 1:1 chat on the phone, with the uid the channel knows the person by. */
export type PhoneConversation = {
  globalId: string
  uid: string
  lastTs: number
}

type CommonInput = {
  fromTs: number
  toTs: number
  onStatus?: (status: PhoneSyncStatus) => void
  signal?: AbortSignal
  timeouts?: PhoneSyncTimeouts
}

export type PhoneSyncClient = {
  /**
   * The phone's 1:1 chats active in the window, newest first. Chats whose
   * person Zalo cannot name (no uid) are left out; `unresolved` counts them.
   */
  listConversations: (
    input: CommonInput,
  ) => Promise<{ conversations: PhoneConversation[]; unresolved: number }>
  /** The messages of the given chats, handed over batch by batch. */
  fetchMessages: (
    input: CommonInput & {
      conversations: PhoneConversation[]
      onMessages: (messages: ZaloPersonalMessagePayload[]) => Promise<void>
    },
  ) => Promise<void>
}

const ONE_ONE_PREFIX = "oneone/"

/**
 * The phone sync for one connected account. The identity key lives as long
 * as the client, like Zalo Web's per-page key; every request gets a fresh
 * ephemeral key inside `runPhoneSyncSession`.
 */
export const createPhoneSyncClient = (deps: {
  channel: PhoneSyncChannel
  api: API
}): PhoneSyncClient => {
  let identity: ZprotoKeyPair | null = null
  let requestIndex = 0

  const prepare = async () => {
    const zproto = await loadZproto()
    identity ??= zproto.generateKeyPair()
    requestIndex += 1
    return { zproto, identity, requestIndex }
  }

  return {
    listConversations: async (input) => {
      const { zproto, identity: ik, requestIndex: index } = await prepare()
      const found: SyncConversation[] = []
      await runPhoneSyncSession({
        channel: deps.channel,
        zproto,
        identity: ik,
        type: "conversation",
        queries: [
          {
            partition: "",
            from: input.fromTs,
            to: input.toTs,
            limit: NO_LIMIT,
          },
        ],
        deviceName: DEVICE_NAME,
        requestIndex: index,
        onStatus: input.onStatus,
        signal: input.signal,
        timeouts: input.timeouts,
        onBatch: ({ decoder, file, batchType }) => {
          found.push(...decoder.conversations(file, batchType))
          return Promise.resolve()
        },
      })
      const oneOne = found.filter(
        (conversation) =>
          conversation.convType === SYNC_CONV_TYPE.oneOne &&
          conversation.lastTs >= input.fromTs,
      )
      const uids = await resolveGlobalIds(
        deps.api,
        oneOne.map((conversation) => conversation.convId),
      )
      // The account's own "My Cloud" notes: the live listener drops them too.
      const ownId = String(deps.api.getOwnId())
      const byGlobalId = new Map<string, PhoneConversation>()
      const selfIds = new Set<string>()
      for (const conversation of oneOne) {
        const uid = uids.get(conversation.convId)
        if (uid === ownId) {
          selfIds.add(conversation.convId)
          continue
        }
        if (uid) {
          byGlobalId.set(conversation.convId, {
            globalId: conversation.convId,
            uid,
            lastTs: conversation.lastTs,
          })
        }
      }
      const conversations = [...byGlobalId.values()].sort(
        (a, b) => b.lastTs - a.lastTs,
      )
      return {
        conversations,
        unresolved:
          new Set(oneOne.map((c) => c.convId)).size -
          byGlobalId.size -
          selfIds.size,
      }
    },

    fetchMessages: async (input) => {
      const { zproto, identity: ik, requestIndex: index } = await prepare()
      const byGlobalId = new Map(
        input.conversations.map((conversation) => [
          conversation.globalId,
          conversation,
        ]),
      )
      await runPhoneSyncSession({
        channel: deps.channel,
        zproto,
        identity: ik,
        type: "message",
        queries: input.conversations.map((conversation) => ({
          partition: `${ONE_ONE_PREFIX}${conversation.globalId}`,
          from: input.fromTs,
          to: input.toTs,
          limit: NO_LIMIT,
        })),
        deviceName: DEVICE_NAME,
        requestIndex: index,
        onStatus: input.onStatus,
        signal: input.signal,
        timeouts: input.timeouts,
        onBatch: async ({ decoder, file, batchType }) => {
          const payloads: ZaloPersonalMessagePayload[] = []
          for (const partition of decoder.partitions(file, batchType)) {
            if (!partition.id.startsWith(ONE_ONE_PREFIX)) {
              continue
            }
            const conversation = byGlobalId.get(
              partition.id.slice(ONE_ONE_PREFIX.length),
            )
            if (!conversation) {
              continue
            }
            for (const message of partition.messages) {
              const payload = toPhoneSyncPayload(message, conversation)
              if (payload) {
                payloads.push(payload)
              }
            }
          }
          if (payloads.length > 0) {
            await input.onMessages(payloads)
          }
        },
      })
    },
  }
}
