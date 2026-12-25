// Permission lists with no imports and no side effects, so client components
// and the Edge bundle can read them (`@chatbotx.io/integration-messenger/scopes`).

export const MESSENGER_SCOPES = [
  "email",
  "public_profile",
  "pages_manage_ads",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_read_user_content",
  "pages_manage_posts",
  "pages_manage_engagement",
  "pages_messaging",
  "pages_show_list",
  "business_management",
  "pages_utility_messaging",
]

/**
 * `MESSENGER_SCOPES` minus the two identity-only scopes (`email`,
 * `public_profile` are not Graph permissions and are implicitly present on
 * every token). Used to decide whether a Facebook SSO token already carries
 * every permission the Messenger connect flow would otherwise request, so the
 * page-connect step can reuse it instead of re-running OAuth.
 */
export const MESSENGER_REUSE_REQUIRED_SCOPES = MESSENGER_SCOPES.filter(
  (scope) => scope !== "email" && scope !== "public_profile",
)

/** What a System User token must grant for a Page to work like a Facebook Login one. */
export const REQUIRED_SYSTEM_USER_SCOPES = [
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "pages_read_engagement",
] as const

/** Permissions Facebook login does not ask for: each unlocks one extra feature. */
const SYSTEM_USER_ADD_ON_SCOPES = [
  "leads_retrieval",
  "page_events",
  "marketing_messages_messenger",
  "catalog_management",
] as const

/**
 * What the connect dialog tells the person to tick when they generate a System
 * User token. `required` is what connecting needs; `recommended` and `addOns`
 * only turn features on (an unticked one leaves that feature off). Built from
 * the same lists the connect check and the Facebook login use, so they cannot
 * drift.
 */
export const SYSTEM_USER_PERMISSION_GUIDE = {
  required: REQUIRED_SYSTEM_USER_SCOPES,
  recommended: MESSENGER_REUSE_REQUIRED_SCOPES.filter(
    (scope) =>
      !(REQUIRED_SYSTEM_USER_SCOPES as readonly string[]).includes(scope),
  ),
  addOns: SYSTEM_USER_ADD_ON_SCOPES,
} as const

/**
 * The optional permissions (recommended and add-ons) a token does not grant:
 * the one list the connect preview (server) and the update dry run (client)
 * both show.
 */
export const missingOptionalScopes = (granted: readonly string[]): string[] =>
  [
    ...SYSTEM_USER_PERMISSION_GUIDE.recommended,
    ...SYSTEM_USER_PERMISSION_GUIDE.addOns,
  ].filter((scope) => !granted.includes(scope))
