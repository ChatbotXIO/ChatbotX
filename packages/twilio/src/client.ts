import { TWILIO_API_BASE } from "./constants"

// Edge-safe: Basic auth via btoa, no node:* imports.
export type TwilioCreds = { accountSid: string; authToken: string }

export class TwilioAuthError extends Error {
  constructor() {
    super("Twilio rejected the credentials")
    this.name = "TwilioAuthError"
  }
}

export class TwilioApiError extends Error {
  readonly status: number
  readonly code: number | null
  constructor(status: number, code: number | null, message: string) {
    super(message)
    this.name = "TwilioApiError"
    this.status = status
    this.code = code
  }
}

/** Basic auth header for a Twilio request (also used to download MMS media). */
export const twilioAuthHeader = (c: TwilioCreds) =>
  `Basic ${btoa(`${c.accountSid}:${c.authToken}`)}`

/** Upper bound for one Twilio call, so a hung connection cannot stall a worker. */
export const TWILIO_REQUEST_TIMEOUT_MS = 15_000

export async function twilioRequest(
  c: TwilioCreds,
  url: string,
  init: {
    method?: "GET" | "POST" | "DELETE"
    form?: Record<string, string> | URLSearchParams
    signal?: AbortSignal
  } = {},
): Promise<Response> {
  const { form } = init
  return await fetch(url, {
    method: init.method ?? (form ? "POST" : "GET"),
    headers: {
      authorization: twilioAuthHeader(c),
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form) : undefined,
    signal: init.signal ?? AbortSignal.timeout(TWILIO_REQUEST_TIMEOUT_MS),
  })
}

export async function toTwilioError(
  res: Response,
): Promise<TwilioAuthError | TwilioApiError> {
  if (res.status === 401) {
    return new TwilioAuthError()
  }
  const body = (await res.json().catch(() => null)) as {
    code?: number
    message?: string
  } | null
  return new TwilioApiError(
    res.status,
    body?.code ?? null,
    body?.message ?? `Twilio API error ${res.status}`,
  )
}

export async function fetchTwilioAccount(
  c: TwilioCreds,
): Promise<{ sid: string; friendlyName: string; status: string }> {
  const res = await twilioRequest(
    c,
    `${TWILIO_API_BASE}/Accounts/${c.accountSid}.json`,
  )
  if (!res.ok) {
    throw await toTwilioError(res)
  }
  const j = (await res.json()) as {
    sid: string
    friendly_name: string
    status: string
  }
  return { sid: j.sid, friendlyName: j.friendly_name, status: j.status }
}
