import { setTimeout } from "node:timers/promises"
import { deviceTokenService } from "@chatbotx.io/business"
import {
  Expo,
  type ExpoPushMessage,
  type ExpoPushTicket,
  type ExpoPushToken,
} from "expo-server-sdk"
import { logger } from "../../lib/logger"

export type PushContent = {
  title: string
  body: string
  data: Record<string, string>
}

const CHUNK_RETRY_DELAY_MS = 2000

type PushChunk = { expoProjectId: string | null; messages: ExpoPushMessage[] }

const isUnregistered = (ticket: ExpoPushTicket | undefined): boolean =>
  ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered"

/** Sends each chunk on its own: one failing does not stop the others. */
const sendChunks = async (expo: Expo, chunks: PushChunk[]) => {
  const staleTokens: string[] = []
  const failures: { chunk: PushChunk; error: unknown }[] = []
  for (const chunk of chunks) {
    try {
      const tickets = await expo.sendPushNotificationsAsync(chunk.messages)
      // Tickets come back in the order of the messages.
      const stale = chunk.messages.filter((_, index) =>
        isUnregistered(tickets[index]),
      )
      staleTokens.push(...stale.flatMap(({ to }) => to))
    } catch (error) {
      failures.push({ chunk, error })
    }
  }
  return { staleTokens, failures }
}

/**
 * Sends one push to every device of `userIds`. Malformed and unregistered
 * tokens are pruned. `content` is only built once there is a device to send
 * to. Expo rejects a request that mixes projects, so each project (app) gets its
 * own chunks. Throws when every chunk failed, so BullMQ retries; when only some
 * failed, those are retried once in place.
 */
export const deliverPushToUsers = async (input: {
  expo: Expo
  userIds: string[]
  content: () => Promise<PushContent>
}): Promise<void> => {
  const { expo, userIds } = input
  if (userIds.length === 0) {
    return
  }

  const deviceTokens = await deviceTokenService.findByUserIds({ userIds })
  if (deviceTokens.length === 0) {
    return
  }

  const validTokens: { token: ExpoPushToken; expoProjectId: string | null }[] =
    []
  const invalidTokens: string[] = []
  for (const deviceToken of deviceTokens) {
    if (Expo.isExpoPushToken(deviceToken.token)) {
      validTokens.push({
        token: deviceToken.token,
        expoProjectId: deviceToken.expoProjectId,
      })
    } else {
      invalidTokens.push(deviceToken.token)
    }
  }

  if (invalidTokens.length > 0) {
    await deviceTokenService.deleteByTokens({ tokens: invalidTokens })
  }

  if (validTokens.length === 0) {
    return
  }

  const { title, body, data } = await input.content()

  const toMessage = (token: ExpoPushToken): ExpoPushMessage => ({
    to: token,
    title,
    body,
    data,
    sound: "default",
    channelId: "default",
    priority: "high",
  })

  // Tokens without a project (old app builds) form their own group.
  const tokensByProject = Map.groupBy(
    validTokens,
    ({ expoProjectId }) => expoProjectId,
  )
  const chunks = [...tokensByProject].flatMap(([expoProjectId, group]) =>
    expo
      .chunkPushNotifications(group.map(({ token }) => toMessage(token)))
      .map((messages) => ({ expoProjectId, messages })),
  )

  const firstPass = await sendChunks(expo, chunks)
  for (const { error, chunk } of firstPass.failures) {
    logger.warn(
      { err: error, expoProjectId: chunk.expoProjectId },
      "Expo push chunk failed",
    )
  }

  // Nothing was delivered: throw so BullMQ retries the whole job.
  if (firstPass.failures.length === chunks.length) {
    throw new Error(`All ${chunks.length} Expo push chunk(s) failed to send`)
  }

  const staleTokens = firstPass.staleTokens
  // Some chunks were delivered, so a job retry would send those twice. Retry
  // only the failed ones, here, once.
  if (firstPass.failures.length > 0) {
    await setTimeout(CHUNK_RETRY_DELAY_MS)
    const retry = await sendChunks(
      expo,
      firstPass.failures.map(({ chunk }) => chunk),
    )
    staleTokens.push(...retry.staleTokens)
    for (const { error, chunk } of retry.failures) {
      logger.error(
        { err: error, expoProjectId: chunk.expoProjectId },
        "Expo push chunk failed after retry, notification dropped",
      )
    }
  }

  if (staleTokens.length > 0) {
    await deviceTokenService.deleteByTokens({ tokens: staleTokens })
    logger.info(
      { count: staleTokens.length },
      "pruned stale device push tokens",
    )
  }
}
