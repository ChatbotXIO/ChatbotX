/** How long a sent message id is remembered to recognise its echo. */
export const OWN_SEND_TTL_SECONDS = 10 * 60

/**
 * Ephemeral-store key of a message id ChatbotX sent: the send path writes it,
 * the receive path takes it to drop that message's echo.
 */
export const ownSendKey = (msgId: string): string => `own:${msgId}`
