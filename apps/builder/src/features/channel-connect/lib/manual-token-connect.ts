/** The translator the helpers here take: the caller's `useTranslations()`. */
export type ManualTokenTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string

/**
 * The message keys the shared manual-token components read, relative to a
 * channel's `messagesPrefix`. A channel that adds `manualTokenConnect` to
 * `CONNECT_CHANNEL_REGISTRY` provides every one of them under its own
 * namespace (`__tests__/manual-token-connect-messages.test.ts` fails when one
 * is missing). `pages.*` and `update.pageAssigned` name the connectable
 * accounts, whatever the channel calls them.
 */
export const MANUAL_TOKEN_MESSAGE_KEYS = [
  "badge",
  "connect.selectPages",
  "ownApp.callbackUrl",
  "ownApp.subscribeFields",
  "ownApp.unsignedWebhookNotice",
  "ownApp.verifyToken",
  "ownApp.webhookHint",
  "ownApp.webhookTitle",
  "pages.empty",
  "pages.hint",
  "pages.otherWorkspace",
  "pages.ready",
  "pages.thisWorkspace",
  "pages.title",
  "permissions.advancedDescription",
  "permissions.advancedTitle",
  "permissions.copy",
  "permissions.notListed",
  "preview.allGranted",
  "preview.app",
  "preview.expires",
  "preview.expiresNever",
  "preview.expiresUnknown",
  "preview.expiresWarning",
  "preview.notGranted",
  "preview.notGrantedHint",
  "preview.permissionsUnknown",
  "preview.required",
  "preview.type",
  "token.label",
  "token.placeholder",
  "token.verify",
  "update.alsoOthers",
  "update.appMatches",
  "update.close",
  "update.description",
  "update.moreFeaturesHint",
  "update.newlyGranted",
  "update.no",
  "update.noLongerGranted",
  "update.pageAssigned",
  "update.permissions",
  "update.permissionsUnknown",
  "update.sameApp",
  "update.save",
  "update.saved",
  "update.stillMissing",
  "update.switchDescription",
  "update.switchTitle",
  "update.title",
  "update.yes",
] as const
export type ManualTokenMessageKey = (typeof MANUAL_TOKEN_MESSAGE_KEYS)[number]

/** One account (a Page, ...) the pasted token reaches. */
export type ManualTokenItem = {
  id: string
  name: string
  selectable: boolean
  /** Full message key of why it can or cannot be connected. */
  statusKey: string
}

/** What a verified token reaches, in the channel-neutral shape the shared components render. */
export type ManualTokenPreview = {
  appId: string
  /** Unix seconds; 0 never expires, `null` the provider did not say. */
  tokenExpiresAt: number | null
  /** `null`: the provider did not report the permissions. */
  grantedScopes: readonly string[] | null
  /** Optional permissions the token lacks (empty when unknown). */
  missingOptionalScopes: readonly string[]
  items: ManualTokenItem[]
  /** The token belongs to the owner's own app, whose webhook values are then shown. */
  isOwnApp: boolean
}

/** One account's result of a token update (a dry run's forecast, or the save). */
export type ManualTokenUpdateItem = {
  id: string
  name: string
  updated: boolean
  /** Full message key of the outcome (or why it was left unchanged). */
  statusKey: string
  permissions: {
    granted: readonly string[] | null
    added: readonly string[] | null
    removed: readonly string[] | null
    /** Optional permissions the token still lacks. */
    stillMissing: readonly string[]
  }
}

export type ManualTokenUpdate = {
  appId: string
  tokenExpiresAt: number | null
  items: ManualTokenUpdateItem[]
}

/** The values the owner enters in their own app's webhook settings. */
export type ManualTokenOwnApp = {
  appId: string
  webhookUrl: string
  verifyToken: string
}

type ManualTokenGuideStep = {
  /** Full message key of the step. */
  messageKey: string
  /** Shows the permission chips (and the Advanced list) under this step. */
  showScopes?: boolean
}

/**
 * Everything the shared manual-token connect needs from one channel: pasting
 * an access token instead of logging in (WhatsApp's manual connect, Messenger's
 * System User token). The channel supplies this in `CONNECT_CHANNEL_REGISTRY`;
 * the components in `components/manual-token-connect` never name a channel.
 *
 * Next consumer: WhatsApp's own manual form (it still has its private copy).
 */
export type ManualTokenConnectConfig = {
  /** Namespace of the channel's `MANUAL_TOKEN_MESSAGE_KEYS`, e.g. `messenger.systemUser`. */
  messagesPrefix: string
  guide: { titleKey: string; steps: ManualTokenGuideStep[] }
  scopes: {
    required: readonly string[]
    /** Optional permissions, shown under Advanced. */
    groups: { titleKey: string; scopes: readonly string[] }[]
    /** Scope -> message key of the feature it unlocks; a scope without one shows by name. */
    featureKeys: Readonly<Record<string, string>>
  }
  /** What the owner's own app webhook must subscribe to. */
  webhookFields: readonly string[]
  /**
   * Verifies the token with the provider. It writes nothing about the token or
   * its accounts; a channel that lets the owner bring their own app (Messenger)
   * may save the token's app as the owner's own while checking it.
   */
  preview: (input: {
    workspaceId: string
    accessToken: string
  }) => Promise<ManualTokenPreview>
  /** Starts the account picker for the token; resolves to its path. */
  startSession: (input: {
    workspaceId: string
    accessToken: string
  }) => Promise<{ selectPath: string }>
  /**
   * Replaces the token of one account. A dry run writes nothing; `alsoOthers`
   * includes the other accounts the same token identity owns.
   */
  updateToken: (input: {
    workspaceId: string
    id: string
    accessToken: string
    alsoOthers: boolean
    dryRun: boolean
  }) => Promise<ManualTokenUpdate>
  /** The person-facing text of a failed call. */
  errorMessage: (error: unknown, t: ManualTokenTranslator) => string
  /** The person-facing text of a failed token update. */
  updateErrorMessage: (error: unknown, t: ManualTokenTranslator) => string
  /** The owner's own app; `app` is null for anyone who may not see it or while it loads. */
  useOwnApp: (workspaceId: string) => { app: ManualTokenOwnApp | null }
  useInvalidateOwnApp: () => () => void
}
