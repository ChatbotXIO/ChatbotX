/** Opens the QR dialog on arrival (the "create channel" page sends `?connect=1`). */
export const TIKTOK_PERSONAL_CONNECT_PARAM = "connect"

export const tiktokPersonalSettingsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/settings/channels/tiktokPersonal`
