/** The LiveHub Bot API base URL for one workspace. */
export const audiocodesBotUrl = (
  baseUrl: string,
  workspaceId: string,
): string => `${baseUrl}/integrations/voice/audiocodes/${workspaceId}`

const HTTP_SCHEME = /^http(s?):/

/** The URLs LiveHub receives when it creates a conversation. */
export const audiocodesConversationUrls = (
  baseUrl: string,
  workspaceId: string,
  conversationId: string,
) => {
  const conversationBase = `${audiocodesBotUrl(baseUrl, workspaceId)}/conversations/${conversationId}`
  const wsBase = baseUrl.replace(HTTP_SCHEME, "ws$1:")
  return {
    activitiesURL: `${conversationBase}/activities`,
    refreshURL: `${conversationBase}/refresh`,
    disconnectURL: `${conversationBase}/disconnect`,
    websocketURL: `${wsBase}/ws/voice/audiocodes/${conversationId}`,
  }
}
