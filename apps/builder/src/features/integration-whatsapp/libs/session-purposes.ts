/**
 * The WhatsApp connect flows, keyed by the stored `ConnectSession.purpose`.
 * `returnPath` is the page the OAuth callback sends the browser back to, and
 * `keptParams` the return page's own parameters it may carry there (the start
 * route takes them from `returnQuery`): CAPI reopens the Conversions surface
 * and filters it started from, as the Messenger and Instagram connects do; a
 * first connect keeps a template share page's flow. A connect with no
 * workspace yet (an empty id) returns to the WhatsApp card without one.
 */
export const WHATSAPP_SESSION_FLOWS = {
  connect: {
    returnPath: (workspaceId: string) =>
      workspaceId
        ? `/channels/create?channel=whatsapp&workspaceId=${encodeURIComponent(workspaceId)}`
        : "/channels/create?channel=whatsapp",
    keptParams: ["fromTemplate"],
  },
  whatsapp_reconnect: {
    returnPath: (workspaceId: string) =>
      `/space/${encodeURIComponent(workspaceId)}/settings/channels/whatsapp`,
    keptParams: [],
  },
  capi: {
    returnPath: (workspaceId: string) =>
      `/space/${encodeURIComponent(workspaceId)}/conversions/destinations`,
    keptParams: ["destination", "step", "edit", "classification", "q"],
  },
} as const satisfies Record<
  string,
  {
    returnPath: (workspaceId: string) => string
    keptParams: readonly string[]
  }
>

export type WhatsappSessionPurpose = keyof typeof WHATSAPP_SESSION_FLOWS

export const isWhatsappSessionPurpose = (
  purpose: string,
): purpose is WhatsappSessionPurpose =>
  Object.hasOwn(WHATSAPP_SESSION_FLOWS, purpose)

/** The start route's `purpose` query value → the stored session purpose. */
export function resolveWhatsappStartPurpose(
  param: string | null,
): WhatsappSessionPurpose {
  if (param === "reconnect") {
    return "whatsapp_reconnect"
  }
  if (param === "capi") {
    return "capi"
  }
  return "connect"
}

/** The flow's return page as a relative URL, carrying what its callback needs. */
export function buildWhatsappReturnUrl(
  purpose: WhatsappSessionPurpose,
  workspaceId: string,
  params: Record<string, string>,
): string {
  const url = new URL(
    WHATSAPP_SESSION_FLOWS[purpose].returnPath(workspaceId),
    "https://return.invalid",
  )
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return `${url.pathname}${url.search}`
}
