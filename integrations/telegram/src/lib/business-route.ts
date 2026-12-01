/**
 * Telegram Business: a bot connected to a user's business account receives
 * that account's private chats as `business_message` updates and replies in
 * them by passing the connection id on every send.
 *
 * The connection is remembered on the contact's DM conversation, as its
 * channel conversation id (`Conversation.additionalAttributes.channelConversationId`,
 * handed back on every send as `contact.sourceConversationId`):
 *
 * - `business:<connection id>` — the last message came through the business
 *   account, so replies go out from it;
 * - `bot` — the last message was sent to the bot itself, so replies go out
 *   from the bot.
 *
 * Each inbound message rewrites the value, so a person who writes both to the
 * bot and to the business account is answered where they wrote last. A
 * conversation with no value (every contact before this feature) is the bot.
 */
const BUSINESS_ROUTE_PREFIX = "business:"

export const TELEGRAM_BOT_ROUTE = "bot"

export const toTelegramChannelConversationId = (
  businessConnectionId: string | null | undefined,
): string =>
  businessConnectionId
    ? `${BUSINESS_ROUTE_PREFIX}${businessConnectionId}`
    : TELEGRAM_BOT_ROUTE

export const resolveBusinessConnectionId = (contact: {
  sourceConversationId?: string | null
}): string | undefined => {
  const stored = contact.sourceConversationId
  if (!stored?.startsWith(BUSINESS_ROUTE_PREFIX)) {
    return
  }
  const id = stored.slice(BUSINESS_ROUTE_PREFIX.length)
  return id || undefined
}

/**
 * Adds the contact's business connection, when it has one, to a send payload.
 * A payload without one is returned as is, so the bot sends as itself.
 */
export const withBusinessRoute = (contact: {
  sourceConversationId?: string | null
}) => {
  const businessConnectionId = resolveBusinessConnectionId(contact)
  return <T extends object>(
    payload: T,
  ): T & { business_connection_id?: string } =>
    businessConnectionId
      ? { ...payload, business_connection_id: businessConnectionId }
      : payload
}

/**
 * The stored id of a message in a business chat. Telegram numbers a business
 * account's chat with a customer separately from the bot's own chat with the
 * same person, while both land in one ChatbotX conversation, so a bare
 * `message_id` could repeat and make the second message look like a
 * duplicate of the first. Prefixing the connection keeps them apart. A bot
 * chat keeps the bare id, as before.
 */
export const toTelegramMessageSourceId = (
  messageId: number | string,
  businessConnectionId: string | null | undefined,
): string =>
  businessConnectionId
    ? `${businessConnectionId}:${messageId}`
    : String(messageId)

/** `toTelegramMessageSourceId` bound to a contact's current reply route. */
export const messageSourceIdFor = (contact: {
  sourceConversationId?: string | null
}) => {
  const businessConnectionId = resolveBusinessConnectionId(contact)
  return (messageId: number): string =>
    toTelegramMessageSourceId(messageId, businessConnectionId)
}
