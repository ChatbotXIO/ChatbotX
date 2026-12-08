const START_PATH = "/channels/create/whatsapp/start"

/** Begin the server-owned OAuth flow for a new number in the current tab. */
export function navigateWhatsappConnect(
  workspaceId: string | null | undefined,
  connectExisting: boolean,
) {
  const params = new URLSearchParams({
    connectExisting: connectExisting ? "1" : "0",
  })
  if (workspaceId) {
    params.set("workspaceId", workspaceId)
  }
  // The start route keeps only what the flow allows from it (a template share page's flow).
  if (window.location.search) {
    params.set("returnQuery", window.location.search.slice(1))
  }
  window.location.assign(`${START_PATH}?${params}`)
}

/**
 * Begin a reconnect or CAPI connect of an existing number in the current tab.
 * `returnQuery` is the return page's query; the start route keeps only the
 * parameters its flow allows.
 */
export function navigateWhatsappIntegration(
  purpose: "reconnect" | "capi",
  workspaceId: string,
  integrationId: string,
  returnQuery?: string,
) {
  const params = new URLSearchParams({ workspaceId, purpose, integrationId })
  if (returnQuery) {
    params.set("returnQuery", returnQuery)
  }
  window.location.assign(`${START_PATH}?${params}`)
}
