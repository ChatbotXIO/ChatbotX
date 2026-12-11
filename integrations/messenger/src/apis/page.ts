import type { Context } from "@chatbotx.io/sdk"
import z from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { MessengerAPIException, MessengerException, rescue } from "../exception"
import { facebookGraphClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import type {
  MessengerAuthValue,
  MessengerProfileRequest,
  PersonaRequest,
  SyncPersonaInput,
} from "../schema"
import { MARKETING_MESSAGE_ECHOES_FIELD } from "../schema"
import { hasLeadsRetrieval } from "./auth"

export const PAGE_SUBSCRIBE_SCOPES = [
  "messages",
  "messaging_postbacks",
  "messaging_optins",
  "message_reads",
  "messaging_referrals",
  "message_echoes",
  "messaging_customer_information",
  "messaging_feedback",
  "messaging_policy_enforcement",
  "feed",
  "inbox_labels",
  "live_videos",
  "standby",
  // Handover Protocol events (pass/take/request_thread_control, app_roles).
  // Pages connected before this was added are re-subscribed by
  // `apps/worker/scripts/resubscribe-messenger-webhook-fields.ts`.
  "messaging_handovers",
]

/**
 * Page webhook fields for a Facebook Lead Ads-enabled page: the base Messenger
 * set plus `leadgen`. POSTing this to /subscribed_apps preserves the existing
 * subscriptions while adding lead delivery. Note: a later plain Messenger
 * reconnect re-subscribes with `PAGE_SUBSCRIBE_SCOPES` (dropping `leadgen`); the
 * user re-runs "Add New" to restore it.
 */
export const LEAD_ADS_PAGE_SUBSCRIBE_FIELDS = [
  ...PAGE_SUBSCRIBE_SCOPES,
  "leadgen",
]

/**
 * Page webhook fields implied by a token's granted scopes: the base Messenger
 * set, plus `leadgen` when the token carries `leads_retrieval`. Lets callers
 * subscribe a page to exactly what its scopes support without special-casing
 * lead-ads at each site.
 */
export function scopesToPageSubscribeFields(
  scopes: string[] | undefined,
): string[] {
  return hasLeadsRetrieval(scopes)
    ? LEAD_ADS_PAGE_SUBSCRIBE_FIELDS
    : PAGE_SUBSCRIBE_SCOPES
}

export const exchangeLongLivedToken = (
  settings: {
    clientId: string
    clientSecret: string
    version?: string
  },
  accessToken: string,
): Promise<string> => {
  const { version = DEFAULT_API_VERSION } = settings
  const endpoint = `${version}/oauth/access_token`

  return rescue(endpoint, async () => {
    const res: { access_token: string } = await facebookGraphClient.get(
      endpoint,
      {
        searchParams: {
          grant_type: "fb_exchange_token",
          client_id: settings.clientId as string,
          client_secret: settings.clientSecret as string,
          fb_exchange_token: accessToken,
        },
      },
    )
    return res.access_token
  })
}

export const getAccountPictureUrl = async (props: {
  ctx: Context<MessengerAuthValue>
}): Promise<string | undefined> => {
  const { ctx } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const pageId = ctx.auth.metadata.pageId
  const accessToken = ctx.auth.tokens.accessToken
  const endpoint = `${version}/${pageId}`

  try {
    return await rescue(endpoint, async () => {
      const res: { picture?: { data?: { url?: string } } } =
        await facebookGraphClient.get(endpoint, {
          searchParams: {
            fields: "picture.type(large){url}",
            access_token: accessToken,
          },
        })
      return res.picture?.data?.url
    })
  } catch {
    return
  }
}

/** Marketing Messages webhook fields every connected Page must carry. */
export const MARKETING_MESSAGE_PAGE_SUBSCRIBE_FIELDS = [
  MARKETING_MESSAGE_ECHOES_FIELD,
  "marketing_message_deliveries",
  "marketing_message_delivery_failed",
] as const

/** The Page webhook field that carries reviews and the comments under them. */
export const RATINGS_PAGE_SUBSCRIBE_FIELD = "ratings"

/**
 * Graph errors that mean Meta refused the requested fields themselves: 100
 * (invalid parameter) and the 200-299 permission range. Anything else (5xx,
 * rate limits 4/17/32/613, network) is not about the fields, so it must not
 * step the subscription down to a smaller list.
 */
const MIN_PERMISSION_CODE = 200
const MAX_PERMISSION_CODE = 299
const INVALID_PARAMETER_CODE = 100

const isFieldsRefusedError = (error: unknown): boolean => {
  if (!(error instanceof MessengerException)) {
    return false
  }
  const code = Number(error.code)
  return (
    code === INVALID_PARAMETER_CODE ||
    (code >= MIN_PERMISSION_CODE && code <= MAX_PERMISSION_CODE)
  )
}

/**
 * Subscribes the Page to the app webhook. `subscribed_fields` REPLACES the
 * app's list, so `subscribedFields` must be the complete set to keep.
 *
 * Marketing Messages fields and `ratings` are best-effort and are separated
 * from the mandatory base: when an option is on, its fields are taken out of
 * `subscribedFields` and requested only by the attempt that includes them, so
 * a fallback genuinely omits them even if the Page already held them. Fields
 * of an option that is off stay in the base as given. Attempts run in order,
 * each only after Meta refused the previous fields (Graph code 100 or
 * 200-299): `base ∪ marketing ∪ ratings` → `base ∪ marketing` → `base ∪
 * ratings` → `base`, skipping the sets whose option is off. Any other error is
 * rethrown at once so the caller retries. Each fallback logs
 * `pageSubscriptionFallback` with the dropped set. A refused last attempt
 * throws. Resolves to the comma-separated fields the Page accepted.
 */
export const subscribePageToAppWebhook = async (props: {
  pageId: string
  accessToken: string
  version?: string
  subscribedFields?: string
  includeMarketingMessages?: boolean
  includeRatings?: boolean
}): Promise<string> => {
  const { version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/me/subscribed_apps`
  const includeMarketing =
    props.includeMarketingMessages ?? props.subscribedFields === undefined
  const includeRatings = props.includeRatings ?? includeMarketing
  const marketing: readonly string[] = includeMarketing
    ? MARKETING_MESSAGE_PAGE_SUBSCRIBE_FIELDS
    : []
  const ratings: readonly string[] = includeRatings
    ? [RATINGS_PAGE_SUBSCRIBE_FIELD]
    : []
  const optional = new Set([...marketing, ...ratings])
  const base = (props.subscribedFields ?? PAGE_SUBSCRIBE_SCOPES.join(","))
    .split(",")
    .filter((field) => field !== "" && !optional.has(field))

  const post = (fields: string) =>
    rescue(endpoint, () =>
      facebookGraphClient.post(endpoint, {
        headers: { Authorization: `Bearer ${props.accessToken}` },
        json: { subscribed_fields: fields },
      }),
    )

  const withFields = (extra: readonly string[]) => [...base, ...extra].join(",")
  const attempts = [
    ...(marketing.length > 0 && ratings.length > 0
      ? [withFields([...marketing, ...ratings])]
      : []),
    ...(marketing.length > 0 ? [withFields(marketing)] : []),
    ...(ratings.length > 0 ? [withFields(ratings)] : []),
    withFields([]),
  ]

  let lastError: unknown
  for (const [index, fields] of attempts.entries()) {
    try {
      await post(fields)
      return fields
    } catch (err) {
      lastError = err
      const next = attempts[index + 1]
      if (next === undefined || !isFieldsRefusedError(err)) {
        break
      }
      const kept = new Set(next.split(","))
      logger.warn(
        {
          err,
          event: "pageSubscriptionFallback",
          pageId: props.pageId,
          dropped: fields.split(",").filter((field) => !kept.has(field)),
        },
        "Page subscription with optional fields failed; retrying with fewer fields",
      )
    }
  }
  throw lastError
}

/**
 * Routing fields every connected Page must carry (Conversation Routing).
 * Subset of `PAGE_SUBSCRIBE_SCOPES`.
 */
export const ROUTING_PAGE_SUBSCRIBE_FIELDS = [
  "messaging_handovers",
  "standby",
] as const

const pageSubscribedAppsSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).optional(),
        subscribed_fields: z.array(z.string()).optional(),
      }),
    )
    .optional(),
})

/**
 * GET `/me/subscribed_apps`: the webhook fields the Page is currently
 * subscribed to. `POST /me/subscribed_apps` REPLACES this list, so a caller
 * that re-subscribes must start from these to avoid dropping a field (for
 * example `leadgen`). When `appId` is given only that app's entry is read
 * (the list holds one entry per subscribed app); an app with no entry yields
 * `[]`. Throws on an API failure: the caller decides the fallback.
 */
export const getPageSubscribedFields = async (props: {
  accessToken: string
  version?: string
  appId?: string | null
}): Promise<string[]> => {
  const { version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/me/subscribed_apps`

  const response: unknown = await rescue(endpoint, () =>
    facebookGraphClient.get<unknown>(endpoint, {
      headers: { Authorization: `Bearer ${props.accessToken}` },
    }),
  )
  const parsed = pageSubscribedAppsSchema.safeParse(response)
  if (!parsed.success) {
    throw new MessengerAPIException(
      "Unexpected /me/subscribed_apps response shape",
    )
  }
  const entries = (parsed.data.data ?? []).filter(
    (entry) => !props.appId || String(entry.id) === props.appId,
  )
  return [...new Set(entries.flatMap((entry) => entry.subscribed_fields ?? []))]
}

export const unsubscribePageFromAppWebhook = (props: {
  pageId: string
  appAccessToken: string
  version?: string
}): Promise<void> => {
  const { version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${props.pageId}/subscribed_apps`

  return rescue(endpoint, async () => {
    const response = await facebookGraphClient.delete<{ success?: boolean }>(
      endpoint,
      {
        headers: {
          Authorization: `Bearer ${props.appAccessToken}`,
        },
      },
    )

    if (response.success !== true) {
      throw new MessengerAPIException(
        `Unsubscribe failed for page ${props.pageId}`,
      )
    }
  })
}

export const updateProfile = (props: {
  ctx: Context<MessengerAuthValue>
  params: MessengerProfileRequest
}): Promise<void> => {
  const { ctx, params } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/me/messenger_profile`

  return rescue(endpoint, () =>
    facebookGraphClient.post(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      json: params,
    }),
  )
}

export const getWhitelistedDomains = (props: {
  ctx: Pick<Context<MessengerAuthValue>, "auth">
}): Promise<string[]> => {
  const { ctx } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/me/messenger_profile`

  return rescue(endpoint, async () => {
    const response: { whitelisted_domains?: string[] } =
      await facebookGraphClient.get(endpoint, {
        headers: {
          Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
        },
        searchParams: {
          fields: "whitelisted_domains",
        },
      })

    return response.whitelisted_domains ?? []
  })
}

export const normalizeMessengerWhitelistedDomain = (
  appUrl: string,
): string | undefined => {
  try {
    const url = new URL(appUrl)
    if (url.protocol !== "https:") {
      return
    }
    return url.origin
  } catch {
    return
  }
}

export const ensureMessengerWhitelistedDomain = async (props: {
  ctx: Context<MessengerAuthValue>
  appUrl?: string
}): Promise<void> => {
  const domain = normalizeMessengerWhitelistedDomain(
    props.appUrl ?? props.ctx.platform.appUrl,
  )
  if (!domain) {
    return
  }

  const whitelistedDomains = await getWhitelistedDomains({ ctx: props.ctx })
  if (whitelistedDomains.includes(domain)) {
    return
  }

  await updateProfile({
    ctx: props.ctx,
    params: {
      whitelisted_domains: [...whitelistedDomains, domain],
    },
  })
}

export const createPersona = (props: {
  ctx: Context<MessengerAuthValue>
  persona: NonNullable<PersonaRequest>
}): Promise<{ personaId?: string }> => {
  const { ctx, persona } = props
  const endpoint = "me/personas"

  return rescue(endpoint, async () => {
    const response: { id: string } = await facebookGraphClient.post(
      `${endpoint}?access_token=${ctx.auth.tokens.accessToken}`,
      {
        headers: {
          "Content-Type": "application/json",
        },
        json: persona,
      },
    )
    return { personaId: response.id }
  })
}

export const listPersonas = (props: {
  ctx: Context<MessengerAuthValue>
}): Promise<Array<{ id: string; name?: string }>> => {
  const { ctx } = props

  return rescue("me/personas", async () => {
    const response: { data?: Array<{ id: string; name?: string }> } =
      await facebookGraphClient.get("me/personas", {
        headers: {
          Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
        },
      })
    return response.data ?? []
  })
}

const deletePersonaById = (
  ctx: Context<MessengerAuthValue>,
  personaId: string,
): Promise<void> =>
  rescue(`delete persona ${personaId}`, () =>
    facebookGraphClient.delete(personaId, {
      headers: {
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
    }),
  )

/**
 * Reconcile the page's persona list against Facebook so every persona has a
 * Facebook persona id:
 * - personas without a `facebookPersonaId` are created on Facebook (capturing
 *   the returned id);
 * - Facebook personas no longer referenced by the page are deleted.
 *
 * Facebook personas are immutable, so a renamed/re-pictured persona must arrive
 * here with its `facebookPersonaId` cleared by the caller to be recreated.
 *
 * Resilient by design: a single create/delete failure is logged and skipped
 * rather than failing the whole settings save (the persona simply keeps no
 * `facebookPersonaId` and is treated as the page default at send time).
 */
export const syncPersonas = async (props: {
  ctx: Context<MessengerAuthValue>
  personas: SyncPersonaInput[]
}): Promise<{
  personas: Array<{ id: string; facebookPersonaId?: string }>
}> => {
  const { ctx, personas } = props

  const synced = await Promise.all(
    personas.map(async (persona) => {
      if (persona.facebookPersonaId) {
        return { id: persona.id, facebookPersonaId: persona.facebookPersonaId }
      }
      try {
        const { personaId } = await createPersona({
          ctx,
          persona: {
            name: persona.name,
            profile_picture_url: persona.profilePictureUrl,
          },
        })
        return { id: persona.id, facebookPersonaId: personaId }
      } catch (error) {
        logger.error(
          error,
          `Failed to register Messenger persona ${persona.id}`,
        )
        return { id: persona.id, facebookPersonaId: undefined }
      }
    }),
  )

  // Delete Facebook personas no longer referenced by the page.
  try {
    const keep = new Set(
      synced
        .map((persona) => persona.facebookPersonaId)
        .filter((id): id is string => Boolean(id)),
    )
    const existing = await listPersonas({ ctx })
    await Promise.all(
      existing
        .filter((persona) => !keep.has(persona.id))
        .map((persona) => deletePersonaById(ctx, persona.id)),
    )
  } catch (error) {
    logger.error(error, "Failed to reconcile deleted Messenger personas")
  }

  return { personas: synced }
}

export const getPersistentMenu = (props: {
  ctx: Context<MessengerAuthValue>
}): Promise<{
  persistentMenu?: MessengerProfileRequest["persistent_menu"]
}> => {
  const { ctx } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/me/messenger_profile`

  return rescue(endpoint, async () => {
    const response: {
      persistent_menu?: MessengerProfileRequest["persistent_menu"]
    } = await facebookGraphClient.get(endpoint, {
      headers: {
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      searchParams: {
        fields: "persistent_menu",
      },
    })

    return { persistentMenu: response.persistent_menu }
  })
}

/** Messenger profile fields read back after the welcome setup may have changed. */
const MESSENGER_WELCOME_PROFILE_FIELDS = [
  "get_started",
  "ice_breakers",
  "greeting",
] as const

type MessengerWelcomeProfileField =
  (typeof MESSENGER_WELCOME_PROFILE_FIELDS)[number]

/**
 * Only logged, never interpreted, so values stay `unknown`: Meta returns
 * `ice_breakers` in either the legacy or the per-locale format depending on
 * how they were set.
 */
export type MessengerWelcomeProfile = Partial<
  Record<MessengerWelcomeProfileField, unknown>
>

/** Why the welcome profile is being read back; carried into the log line. */
export type MessengerWelcomeProfileCheckReason =
  | "pageConnected"
  | "profileUpdated"
  | "tokenRefreshed"

/**
 * GET `/me/messenger_profile` for the welcome fields. Meta wraps the result in
 * a `data` array (Messenger Profile API reference, "Retrieve Properties").
 *
 * Single attempt (`retry: 0`): this is a diagnostic read, and the Messenger
 * Profile API is limited to 10 calls per 10 minutes per Page, so retrying a
 * 429 would only burn the page's budget and stretch the calling flow.
 */
export const getMessengerWelcomeProfile = (props: {
  ctx: Pick<Context<MessengerAuthValue>, "auth">
}): Promise<MessengerWelcomeProfile> => {
  const { ctx } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/me/messenger_profile`

  return rescue(endpoint, async () => {
    const response: { data?: MessengerWelcomeProfile[] } =
      await facebookGraphClient.get(endpoint, {
        headers: {
          Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
        },
        searchParams: {
          fields: MESSENGER_WELCOME_PROFILE_FIELDS.join(","),
        },
        retry: 0,
      })

    return response.data?.[0] ?? {}
  })
}

/**
 * Best-effort read-back of the page's welcome profile for diagnostics. Never
 * throws or rejects — not even on a malformed `auth` — so it can't fail the
 * connect, settings-save, or token-refresh flow that triggered it.
 *
 * The failure itself is already logged once by the http client / `rescue`;
 * this only adds the page and trigger context at debug level.
 */
export const logMessengerWelcomeProfile = async (props: {
  ctx: Pick<Context<MessengerAuthValue>, "auth">
  reason: MessengerWelcomeProfileCheckReason
}): Promise<void> => {
  const { ctx, reason } = props
  const pageId = ctx.auth?.metadata?.pageId

  try {
    const profile = await getMessengerWelcomeProfile({ ctx })
    logger.info({ pageId, reason, profile }, "Messenger welcome profile")
  } catch (error) {
    logger.debug(
      { err: error, pageId, reason },
      "Skipped Messenger welcome profile read-back",
    )
  }
}

export const deleteProfileFields = (props: {
  ctx: Pick<Context<MessengerAuthValue>, "auth">
  fields: string[]
}): Promise<void> => {
  const { ctx, fields } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/me/messenger_profile`

  return rescue(endpoint, () =>
    facebookGraphClient.delete(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      json: { fields },
    }),
  )
}

export const addBranding = async (props: {
  ctx: Context<MessengerAuthValue>
  title: string
  url: string
}): Promise<void> => {
  const { ctx } = props

  await ensureMessengerWhitelistedDomain({ ctx, appUrl: props.url })

  const { persistentMenu } = await getPersistentMenu({ ctx })

  if (!persistentMenu || persistentMenu.length === 0) {
    await updateProfile({
      ctx,
      params: {
        get_started: {
          payload: "GET_STARTED",
        },
        persistent_menu: [
          {
            locale: "default",
            composer_input_disabled: false,
            call_to_actions: [
              {
                type: "web_url",
                title: props.title,
                url: props.url,
                webview_height_ratio: "full",
              },
            ],
          },
        ],
      },
    })
    return
  }

  const hasBranding = persistentMenu.some((menu) =>
    menu.call_to_actions?.some(
      (action) =>
        action.type === "web_url" &&
        action.url === props.url &&
        action.title === props.title,
    ),
  )

  if (hasBranding) {
    return
  }

  const updatedMenu = persistentMenu.map((menu, index) => {
    if (index === 0) {
      return {
        ...menu,
        call_to_actions: [
          ...(menu.call_to_actions || []),
          {
            type: "web_url" as const,
            title: props.title,
            url: props.url,
            webview_height_ratio: "full" as const,
          },
        ],
      }
    }
    return menu
  })

  await updateProfile({
    ctx,
    params: {
      persistent_menu: updatedMenu,
    },
  })
}
