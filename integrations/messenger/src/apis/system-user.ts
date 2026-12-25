import type {
  ConnectionCandidate,
  ConnectionCandidateUnavailableReason,
  InspectedAccessToken,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { MessengerAPIException, rescue } from "../exception"
import { facebookGraphClient } from "../lib/http-client"
import type {
  ConnectableFacebookPage,
  FacebookPage,
  MessengerAuthValue,
  MessengerConfig,
} from "../schema"
import {
  classifyConnectable,
  debugToken,
  debugTokenDataSchema,
  getDirectPages,
  sortConnectableFirst,
  toPageCandidate,
} from "./auth"

/** The Page task that lets an app message on the Page's behalf. */
const MESSAGING_PAGE_TASK = "MESSAGING"

/**
 * Error `code` (HTTP 502, so retryable) of a `debug_token` reply that is not the
 * documented shape: Meta misbehaving, not the user's token being wrong.
 */
export const DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE =
  "debugTokenUnexpectedResponse"

const UNEXPECTED_RESPONSE_STATUS = 502

/** What the caller needs from `debug_token`: `is_valid` must be present. */
const inspectedTokenSchema = debugTokenDataSchema.required({ is_valid: true })

/**
 * `GET /debug_token` for a pasted token, validated and typed. `appAccessToken`
 * must belong to the app the token was issued to (see `debugToken`). Neither
 * token is logged: they travel as `input_token` / `Authorization` only.
 */
export async function inspectAccessToken({
  inputToken,
  appAccessToken,
  version = DEFAULT_API_VERSION,
}: {
  inputToken: string
  appAccessToken: string
  version?: string
}): Promise<InspectedAccessToken> {
  const parsed = inspectedTokenSchema.safeParse(
    await debugToken({ inputToken, appAccessToken, version }),
  )
  if (!parsed.success) {
    throw new MessengerAPIException(
      "Unexpected debug_token response",
      UNEXPECTED_RESPONSE_STATUS,
      DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE,
    )
  }
  const data = parsed.data
  return {
    isValid: data.is_valid,
    appId: data.app_id ?? null,
    type: data.type ?? null,
    userId: data.user_id ?? null,
    expiresAt: data.expires_at ?? null,
    scopes: data.scopes ?? null,
    error: data.error ?? null,
  }
}

/**
 * The Meta app a token was issued to, read with the token itself
 * (`GET /app?fields=id,name`, which a System User token may call): used only to
 * name the app of a token no held app matches. The token travels in the
 * `Authorization` header and is never logged.
 */
export function readTokenApp({
  accessToken,
  version = DEFAULT_API_VERSION,
}: {
  accessToken: string
  version?: string
}): Promise<{ appId: string; name: string | null }> {
  const endpoint = `${version}/app`
  return rescue(endpoint, async () => {
    const app: { id?: string; name?: string } = await facebookGraphClient.get(
      endpoint,
      {
        searchParams: { fields: "id,name" },
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    )
    if (!app.id) {
      throw new MessengerAPIException(
        "Unexpected app response",
        UNEXPECTED_RESPONSE_STATUS,
        DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE,
      )
    }
    return { appId: app.id, name: app.name ?? null }
  })
}

/** `GET /me?metadata=1`: `metadata.type` names the node the token acts as. */
const tokenSubjectSchema = z.object({
  id: z.string().min(1),
  metadata: z.object({ type: z.string().optional() }).optional(),
})

/**
 * What the token acts as (`GET /me?fields=id,name&metadata=1`), for a token
 * whose app has no App Secret saved: `debug_token` needs the secret, so the
 * id, and the kind of node it is (`type`: `page` for a Page token, `user` for
 * a user or System User), are read with the token itself. Also the connection
 * health check's probe. The token travels in the `Authorization` header only.
 */
export function readTokenSubject({
  accessToken,
  version = DEFAULT_API_VERSION,
}: {
  accessToken: string
  version?: string
}): Promise<{ id: string; type: string | null }> {
  const endpoint = `${version}/me`
  return rescue(endpoint, async () => {
    const parsed = tokenSubjectSchema.safeParse(
      await facebookGraphClient.get(endpoint, {
        searchParams: { fields: "id,name", metadata: "1" },
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
    )
    if (!parsed.success) {
      throw new MessengerAPIException(
        "Unexpected me response",
        UNEXPECTED_RESPONSE_STATUS,
        DEBUG_TOKEN_UNEXPECTED_RESPONSE_CODE,
      )
    }
    return {
      id: parsed.data.id,
      type: parsed.data.metadata?.type ?? null,
    }
  })
}

/**
 * A System User page is connectable only with a token of its own AND an explicit
 * `MESSAGING` task. Unlike the OAuth rule ("no tasks reported = fully managed"),
 * a missing `tasks` list is not selectable: there is no user session to fall
 * back on, and the parent token is never used for a Page.
 */
function resolveSystemUserUnavailableReason(
  page: FacebookPage,
): ConnectionCandidateUnavailableReason | undefined {
  if (!page.access_token?.trim()) {
    return "missingAccessToken"
  }
  if (!page.tasks?.includes(MESSAGING_PAGE_TASK)) {
    return "insufficientPermissions"
  }
  return
}

/** Every Page the System User token can see, each marked connectable or not. */
export async function listSystemUserPages({
  accessToken,
  version = DEFAULT_API_VERSION,
}: {
  accessToken: string
  version?: string
}): Promise<ConnectableFacebookPage[]> {
  const pages = await getDirectPages(accessToken, version)
  return sortConnectableFirst(
    pages.map((page) =>
      classifyConnectable(page, resolveSystemUserUnavailableReason),
    ),
  )
}

/**
 * Candidates for the connect picker from a System User token's Pages, shaped
 * like `listCandidates`' but carrying only each Page's own token — the System
 * User token itself is never part of any candidate. `systemUserId` is the id
 * the token's `debug_token` named: only it tells this auth apart from another
 * System User's later. The caller proved the token valid and a System User one
 * (`matchTokenApp`) before it has an id to pass.
 */
export function buildSystemUserCandidates({
  credential,
  redirectUrl,
  systemUserId,
  pages,
}: {
  credential: Pick<
    MessengerConfig,
    "clientId" | "clientSecret" | "verifyToken" | "version"
  >
  redirectUrl: string
  systemUserId: string
  pages: ConnectableFacebookPage[]
}): ConnectionCandidate<MessengerAuthValue>[] {
  const version = credential.version ?? DEFAULT_API_VERSION
  return pages.map((page) => {
    const candidate = toPageCandidate({
      page,
      config: credential,
      redirectUrl,
      version,
      // An unavailable Page may have no token; its auth then holds an empty one
      // and, like every unavailable candidate, is never stored. The System User
      // token is never a fallback.
      fallbackAccessToken: "",
      extraMetadata: { loginType: "systemUser", systemUserId },
    })
    // The owner's own app is saved without an App Secret; the auth schema
    // accepts an empty one only when the auth says so.
    return credential.clientSecret
      ? candidate
      : {
          ...candidate,
          auth: { ...candidate.auth, noClientSecret: true as const },
        }
  })
}
