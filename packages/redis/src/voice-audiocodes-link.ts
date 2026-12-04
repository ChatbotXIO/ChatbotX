import type Redis from "ioredis"

/** First frame on every socket open, reconnects included. */
export const AUDIOCODES_BASE_SESSION_PARAMS = {
  sendDTMF: true,
  bargeIn: false,
  bargeInOnDTMF: true,
  sendEventsToBot: ["noUserInput", "playFinished"],
  userNoInputTimeoutMS: 10_000,
  userNoInputRetries: 100,
  dtmfCollect: false,
} as const

/**
 * While a Get User Data question is pending or about to be asked. The submit
 * digit stays "" so `#` arrives inside the value.
 */
export const AUDIOCODES_COLLECT_SESSION_PARAMS = {
  dtmfCollect: true,
  dtmfCollectSubmitDigit: "",
  dtmfCollectInterDigitTimeoutMS: 3000,
  dtmfCollectMaxDigits: 30,
} as const

export const AUDIOCODES_COLLECT_OFF_PARAMS = { dtmfCollect: false } as const

/** Pub/sub channel carrying the conversationId of every pushed frame. */
export const AUDIOCODES_NOTIFY_CHANNEL = "voice:ac:notify"

const LINK_TTL_SECONDS = 3600

export type AudioCodesActivity =
  | {
      type: "message"
      id: string
      text: string
      activityParams?: { bargeIn: boolean }
    }
  | { type: "event"; name: "config"; sessionParams: Record<string, unknown> }
  | { type: "event"; name: "hangup" }
  | {
      type: "event"
      name: "transfer"
      activityParams: { transferTarget: string }
    }

export const audiocodesConfig = (
  sessionParams: Record<string, unknown>,
): AudioCodesActivity => ({ type: "event", name: "config", sessionParams })

export const audiocodesMessage = (
  id: string,
  text: string,
  bargeIn = false,
): AudioCodesActivity => ({
  type: "message",
  id,
  text,
  ...(bargeIn ? { activityParams: { bargeIn: true } } : {}),
})

export const audiocodesHangup = (): AudioCodesActivity => ({
  type: "event",
  name: "hangup",
})

/**
 * Transfers the call (SIP REFER) to an E.164 number. LiveHub needs a
 * "Transfer" routing rule on the bot connection for it to reach the number.
 */
export const audiocodesTransfer = (
  phoneNumber: string,
): AudioCodesActivity => ({
  type: "event",
  name: "transfer",
  activityParams: { transferTarget: `tel:${phoneNumber}` },
})

/** The call's last frame: a transfer when there is a target, else a hang up. */
export const audiocodesEndCall = (
  transferTo?: string | null,
): AudioCodesActivity =>
  transferTo ? audiocodesTransfer(transferTo) : audiocodesHangup()

/** Ack after a DTMF value while collecting: keeps LiveHub listening. */
export const AUDIOCODES_CONFIG_ACK = audiocodesConfig({})

/**
 * One LiveHub frame: `{"activities":[...]}`, each activity stamped with an ISO
 * timestamp and an id (a given id is kept; otherwise a random UUID).
 */
export function audiocodesFrame(
  activities: AudioCodesActivity[],
  now: number = Date.now(),
): string {
  const timestamp = new Date(now).toISOString()
  return JSON.stringify({
    activities: activities.map((activity) => ({
      ...activity,
      id: "id" in activity && activity.id ? activity.id : crypto.randomUUID(),
      timestamp,
    })),
  })
}

const convKey = (conversationId: string) => `voice:ac:conv:${conversationId}`
const outKey = (conversationId: string) => `voice:ac:out:${conversationId}`

// KEYS[1]=outbox. Atomic LRANGE + DEL: a frame is delivered to one drainer.
const DRAIN_LUA = `
local frames = redis.call('LRANGE', KEYS[1], 0, -1)
redis.call('DEL', KEYS[1])
return frames
`

type DrainClient = Redis & {
  voiceAcDrain: (outboxKey: string) => Promise<string[]>
}

const clientsWithDrain = new WeakSet<Redis>()

function withDrain(client: Redis): DrainClient {
  if (!clientsWithDrain.has(client)) {
    client.defineCommand("voiceAcDrain", { numberOfKeys: 1, lua: DRAIN_LUA })
    clientsWithDrain.add(client)
  }
  return client as DrainClient
}

/** ioredis resolves exec() with per-command errors; null when aborted. */
function assertTransaction(results: [Error | null, unknown][] | null): void {
  if (results === null) {
    throw new Error("AudioCodes outbox transaction was aborted")
  }
  for (const [err] of results) {
    if (err) {
      throw err
    }
  }
}

export type AudioCodesConversationRecord = {
  workspaceId: string
  tokenHash: string
}

/**
 * Per-conversation link between the builder (WebSocket owner side, HTTP
 * routes), the worker (producer of spoken frames) and `apps/realtime`.
 */
export const voiceAudioCodesLinkFactory = (
  getRedisClient: () => Promise<Redis>,
) => ({
  async openConversation(
    conversationId: string,
    record: AudioCodesConversationRecord,
  ): Promise<void> {
    const client = await getRedisClient()
    await client.set(
      convKey(conversationId),
      JSON.stringify(record),
      "EX",
      LINK_TTL_SECONDS,
    )
  },

  async getConversation(
    conversationId: string,
  ): Promise<AudioCodesConversationRecord | null> {
    const client = await getRedisClient()
    const raw = await client.get(convKey(conversationId))
    if (raw === null) {
      return null
    }
    try {
      const parsed = JSON.parse(raw) as Partial<AudioCodesConversationRecord>
      if (
        typeof parsed.workspaceId === "string" &&
        typeof parsed.tokenHash === "string"
      ) {
        return { workspaceId: parsed.workspaceId, tokenHash: parsed.tokenHash }
      }
      return null
    } catch {
      return null
    }
  },

  /** Appends one frame to the outbox and tells the socket owner to drain. */
  async push(
    conversationId: string,
    activities: AudioCodesActivity[],
  ): Promise<void> {
    const client = await getRedisClient()
    assertTransaction(
      await client
        .multi()
        .rpush(outKey(conversationId), audiocodesFrame(activities))
        .expire(outKey(conversationId), LINK_TTL_SECONDS)
        .publish(AUDIOCODES_NOTIFY_CHANNEL, conversationId)
        .exec(),
    )
  },

  /** Takes every pending frame atomically, oldest first. */
  async drain(conversationId: string): Promise<string[]> {
    const client = withDrain(await getRedisClient())
    return await client.voiceAcDrain(outKey(conversationId))
  },

  /**
   * Puts frames that could not be sent back before any newer frame, and
   * notifies: the socket may have reconnected to another realtime instance
   * that already drained an empty outbox.
   */
  async requeueFront(conversationId: string, frames: string[]): Promise<void> {
    if (frames.length === 0) {
      return
    }
    const client = await getRedisClient()
    assertTransaction(
      await client
        .multi()
        .lpush(outKey(conversationId), ...[...frames].reverse())
        .expire(outKey(conversationId), LINK_TTL_SECONDS)
        .publish(AUDIOCODES_NOTIFY_CHANNEL, conversationId)
        .exec(),
    )
  },

  async closeConversation(conversationId: string): Promise<void> {
    const client = await getRedisClient()
    await client.del(convKey(conversationId), outKey(conversationId))
  },
})

export type VoiceAudioCodesLink = ReturnType<typeof voiceAudioCodesLinkFactory>
