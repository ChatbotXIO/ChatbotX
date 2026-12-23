/** How long a sent message id is remembered to recognise its echo. */
export const OWN_SEND_TTL_SECONDS = 10 * 60

/**
 * Ephemeral-store key of a client message id ChatbotX sent: the send path
 * writes it, the receive path takes it to drop that message's echo (TikTok
 * echoes our own sends with the same client message id).
 */
export const ownSendKey = (clientMessageId: string): string =>
  `own:${clientMessageId}`
