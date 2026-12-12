import { E2E_BASE_URL } from "./environment"

const API_BASE = `${E2E_BASE_URL}/api`
const POLL_INTERVAL_MS = 1000
const POLL_LIMIT_MS = 60_000

export type ApiResponse<Body> = { status: number; body: Body }

/** A JSON call to the public API (`/v1/...`) with a bearer token; never throws on a non-2xx status. */
export const callApi = async <Body = unknown>(
  token: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ApiResponse<Body>> => {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as Body,
  }
}

/** Fixture setup waits on the worker (inbound messages and replies are queued), so it polls the API until `isDone`. */
export const pollUntil = async <Value>(
  read: () => Promise<Value>,
  isDone: (value: Value) => boolean,
  what: string,
): Promise<Value> => {
  const startedAt = Date.now()
  for (;;) {
    const value = await read()
    if (isDone(value)) {
      return value
    }
    if (Date.now() - startedAt > POLL_LIMIT_MS) {
      throw new Error(`Timed out waiting for ${what} (is the worker running?)`)
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, POLL_INTERVAL_MS)
    })
  }
}

export type InboundMessage = {
  contact: {
    sourceId: string
    firstName: string
    lastName: string
    email: string
  }
  message: { sourceId: string; text: string }
}

/** Sends a customer message through the API channel (`POST /v1/channels/api/messages`); accepted with 202 and processed by the worker. */
export const sendInbound = async (
  channelToken: string,
  inbound: InboundMessage,
): Promise<void> => {
  const sent = await callApi(
    channelToken,
    "POST",
    "/v1/channels/api/messages",
    inbound,
  )
  if (sent.status !== 202) {
    throw new Error(`Inbound message was not accepted: HTTP ${sent.status}`)
  }
}

type ConversationSummary = {
  id: string
  contactId: string
  contact: { email: string | null } | null
}

/** The conversation of the contact with this email, among the workspace's conversations, completed ones included. */
export const findConversation = async (
  workspaceToken: string,
  email: string,
): Promise<{ id: string; contactId: string }> => {
  const listed = await callApi<{ data: ConversationSummary[] }>(
    workspaceToken,
    "GET",
    "/v1/conversations?perPage=100&resolution=all",
  )
  const row = listed.body.data.find((item) => item.contact?.email === email)
  if (!row) {
    throw new Error(`No conversation for ${email}`)
  }
  return { id: row.id, contactId: row.contactId }
}
