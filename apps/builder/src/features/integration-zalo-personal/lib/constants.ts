/** Opens the QR dialog on arrival (the "create channel" page sends `?connect=1`). */
export const ZALO_PERSONAL_CONNECT_PARAM = "connect"

/**
 * Opens the proxy dialog of one account on arrival: the lost-connection
 * dialog links a channel whose proxy stopped working to `?proxy=<id>`.
 */
export const ZALO_PERSONAL_PROXY_PARAM = "proxy"

export const zaloPersonalSettingsPath = (
  workspaceId: string,
  proxyAccountId?: string,
): string => {
  const path = `/space/${workspaceId}/settings/channels/zaloPersonal`
  return proxyAccountId
    ? `${path}?${ZALO_PERSONAL_PROXY_PARAM}=${encodeURIComponent(proxyAccountId)}`
    : path
}
