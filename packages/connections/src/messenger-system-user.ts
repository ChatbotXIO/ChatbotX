import {
  ChatbotXException,
  connectionProviderUnavailableException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import {
  messengerIntegrationService,
  type SystemUserReplaceConflictReason,
} from "@chatbotx.io/business/integration-messenger/service"
import { findSystemUserReplaceBlocker } from "@chatbotx.io/business/integration-messenger/system-user-auth"
import { publishDestinationService } from "@chatbotx.io/business/publish-destination/service"
import {
  MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE,
  type SystemUserPageOutcome,
  type SystemUserPermissionDiff,
  type SystemUserTokenTarget,
} from "@chatbotx.io/database/partials"
import {
  buildSystemUserCandidates,
  classifyAppInspectionFailure,
  inspectAccessToken,
  listSystemUserPages,
  loginTypeOf,
  type MessengerAuthValue,
  REQUIRED_SYSTEM_USER_SCOPES,
  readTokenApp,
  readTokenSubject,
} from "@chatbotx.io/integration-messenger"
import {
  getPageSubscribedFields,
  scopesToPageSubscribeFields,
  subscribePageToAppWebhook,
} from "@chatbotx.io/integration-messenger/apis/page"
import {
  appInspectionFailures,
  type ConnectionCandidateUnavailableReason,
} from "@chatbotx.io/sdk"
import { logger } from "./logger"
import { BLOCKER_EXCEPTIONS } from "./messenger-auth-write-guard"
import {
  describeTokenApp,
  type MatchedTokenApp,
  type MetaTokenProvider,
  matchTokenApp as matchMetaTokenApp,
  UPSTREAM_UNAVAILABLE_STATUS,
} from "./meta-token-match"

/** Messenger's side of matching a System User token: its Page list and its permissions. */
const MESSENGER_TOKEN_PROVIDER: MetaTokenProvider<SystemUserListedPage> = {
  credentialType: "messenger",
  requiredScopes: REQUIRED_SYSTEM_USER_SCOPES,
  listScope: "pages_show_list",
  listPages: listSystemUserPages,
  readTokenApp,
  readTokenSubject,
  classifyFailure: classifyAppInspectionFailure,
  inspectAccessToken,
}

/** Finds which Meta app of the account a pasted Messenger token was issued to and checks it (see `matchTokenApp` of `meta-token-match`). */
export const matchTokenApp = (input: {
  workspaceId: string
  accessToken: string
}): Promise<MatchedTokenApp<SystemUserListedPage>> =>
  matchMetaTokenApp(MESSENGER_TOKEN_PROVIDER, input)

const diffScopes = (
  previous: string[] | null,
  granted: string[] | null,
): SystemUserPermissionDiff => ({
  previous,
  granted,
  added:
    previous && granted
      ? granted.filter((scope) => !previous.includes(scope))
      : null,
  removed:
    previous && granted
      ? previous.filter((scope) => !granted.includes(scope))
      : null,
})

type UnavailableOutcome = Extract<
  SystemUserPageOutcome,
  "notListed" | "missingTask" | "missingPageToken"
>

/**
 * What a listed Page the token cannot use is called, for the preview, the
 * connect and the token update alike. Exhaustive over the provider's reasons,
 * so a new reason cannot be left unmapped.
 */
export const SYSTEM_USER_UNAVAILABLE_OUTCOME_BY_REASON = {
  missingAccessToken: "missingPageToken",
  insufficientPermissions: "missingTask",
} as const satisfies Record<
  ConnectionCandidateUnavailableReason,
  UnavailableOutcome
>

/** A Page as Meta lists it for a System User token. */
export type SystemUserListedPage = Awaited<
  ReturnType<typeof listSystemUserPages>
>[number]

/**
 * Meta's page list for a token already proven valid: an outage is the
 * retryable 502, any other refusal reaches the caller as Meta words it.
 */
export const listPagesOrUnavailable = async (
  accessToken: string,
  version: string | undefined,
): Promise<SystemUserListedPage[]> => {
  try {
    return await listSystemUserPages({ accessToken, version })
  } catch (err) {
    if (
      classifyAppInspectionFailure(err) === appInspectionFailures.enum.transient
    ) {
      logger.warn({ err }, "Meta page list failed for a System User token")
      throw connectionProviderUnavailableException(UPSTREAM_UNAVAILABLE_STATUS)
    }
    throw err
  }
}

/**
 * The Pages of a matched token: the ones matching already listed (an own app
 * without an App Secret), else Meta's list.
 */
export const pagesOfMatch = async (
  match: MatchedTokenApp<SystemUserListedPage>,
  accessToken: string,
): Promise<SystemUserListedPage[]> =>
  match.pages ??
  (await listPagesOrUnavailable(accessToken, match.credential.version))

/**
 * Replaces the stored token of a Page with a pasted System User's Page token.
 * The token must belong to the Page's own app (changing app is a disconnect and
 * a new connect) and, for a Page already connected with a System User, to that
 * same System User; a Page connected with Facebook Login may be converted.
 * `applyTo` `page` updates the Page; `same_system_user` also updates every other
 * Page of this workspace connected through the same app and System User, never
 * a Page of another workspace. Each target is written under its row lock through
 * the reconnect transition, so a `needs_reauth`, `degraded` or `paused` Page
 * recovers (quota checked); the webhook is re-subscribed afterwards, best
 * effort (`subscriptionFailed`: saved, delivery unconfirmed). `dryRun` returns
 * what each outcome would be, with the permission diff, and writes nothing.
 */
export const replacePageToken = async (input: {
  workspaceId: string
  integrationId: string
  accessToken: string
  applyTo: SystemUserTokenTarget
  dryRun: boolean
  /**
   * The callback URL the written auth records (the one a connect stores, from
   * the builder). Never the row's own: a legacy row may hold an empty one,
   * which the auth schema rejects.
   */
  redirectUrl: string
}) => {
  const { workspaceId } = input
  const target = await messengerIntegrationService.findByIdForWorkspace({
    id: input.integrationId,
    workspaceId,
  })
  if (!target) {
    throw notFoundException("Messenger integration not found")
  }
  const match = await matchTokenApp({
    workspaceId,
    accessToken: input.accessToken,
  })
  const { systemUserId } = match
  // The one replacement rule, checked before any Page is read from Meta.
  const blocker = findSystemUserReplaceBlocker(target.auth, {
    clientId: match.credential.clientId,
    metadata: { loginType: "systemUser", systemUserId },
  })
  if (blocker) {
    throw BLOCKER_EXCEPTIONS[blocker]()
  }

  const rows =
    input.applyTo === "same_system_user"
      ? [
          target,
          ...(
            await messengerIntegrationService.listBySystemUser({
              workspaceId,
              appId: match.credential.clientId,
              systemUserId,
            })
          ).filter((row) => row.id !== target.id),
        ]
      : [target]

  const listedPages = new Map(
    (await pagesOfMatch(match, input.accessToken)).map((page) => [
      page.id,
      page,
    ]),
  )
  const previousScopes =
    await publishDestinationService.findGrantedScopesByInbox({
      inboxIds: rows.map((row) => row.inboxId),
      workspaceId,
    })

  const updatePage = async (row: (typeof rows)[number]) => {
    const rowAuth = row.auth as MessengerAuthValue
    const listed = listedPages.get(row.pageId)
    return {
      integrationId: row.id,
      pageId: row.pageId,
      name: listed?.name ?? row.name,
      previouslyConnectedWith:
        MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE[loginTypeOf(rowAuth)],
      permissions: diffScopes(
        previousScopes.get(row.inboxId) ?? null,
        match.grantedScopes,
      ),
      ...(await pageOutcome({
        row,
        rowAuth,
        listedPage: listed,
        match,
        dryRun: input.dryRun,
        redirectUrl: input.redirectUrl,
        workspaceId,
      })),
    }
  }
  // One Page after the other: each write takes its own row locks.
  const pages: Awaited<ReturnType<typeof updatePage>>[] = []
  for (const row of rows) {
    pages.push(await updatePage(row))
  }

  return {
    dryRun: input.dryRun,
    app: describeTokenApp(match),
    systemUserId,
    tokenExpiresAt: match.token.expiresAt,
    pages,
  }
}

/**
 * The webhook fields to subscribe a Page with after a token update. The
 * subscription REPLACES the app's list, so when the granted scopes are unknown
 * (an own app saved without its App Secret) the fields the Page already holds
 * for this app are kept (e.g. `leadgen`), merged with the base fields. When the
 * current fields cannot be read the base fields are used: the update does not fail.
 */
const resubscribeFields = async (input: {
  match: MatchedTokenApp<SystemUserListedPage>
  accessToken: string
}): Promise<string[]> => {
  const { match } = input
  const base = scopesToPageSubscribeFields(match.grantedScopes ?? undefined)
  if (match.grantedScopes) {
    return base
  }
  try {
    const current = await getPageSubscribedFields({
      accessToken: input.accessToken,
      version: match.credential.version,
      appId: match.credential.clientId,
    })
    return [...new Set([...base, ...current])]
  } catch (err) {
    logger.warn(
      { err },
      "Could not read the Page's current webhook fields; subscribing the base fields",
    )
    return base
  }
}

/** What one Page's token update came to: refused before any write, a dry run's forecast, or the write itself. */
const pageOutcome = async (input: {
  row: NonNullable<
    Awaited<ReturnType<typeof messengerIntegrationService.findByIdForWorkspace>>
  >
  rowAuth: MessengerAuthValue
  listedPage: SystemUserListedPage | undefined
  match: MatchedTokenApp<SystemUserListedPage>
  dryRun: boolean
  redirectUrl: string
  workspaceId: string
}): Promise<{
  outcome: SystemUserPageOutcome
  conflictReason: SystemUserReplaceConflictReason | null
}> => {
  const { row, rowAuth, listedPage, match } = input
  if (!listedPage) {
    return { outcome: "notListed", conflictReason: null }
  }
  if (listedPage.unavailableReason) {
    return {
      outcome:
        SYSTEM_USER_UNAVAILABLE_OUTCOME_BY_REASON[listedPage.unavailableReason],
      conflictReason: null,
    }
  }
  if (input.dryRun) {
    return { outcome: "updated", conflictReason: null }
  }
  // One listed Page in, so exactly one candidate out.
  const candidate = buildSystemUserCandidates({
    credential: match.credential,
    redirectUrl: input.redirectUrl,
    systemUserId: match.systemUserId,
    pages: [listedPage],
  })[0] as NonNullable<ReturnType<typeof buildSystemUserCandidates>[number]>
  let replaced: Awaited<
    ReturnType<typeof messengerIntegrationService.replaceSystemUserAuth>
  >
  try {
    replaced = await messengerIntegrationService.replaceSystemUserAuth({
      id: row.id,
      workspaceId: input.workspaceId,
      auth: candidate.auth,
      pageName: listedPage.name,
      expectedAccessToken: rowAuth.tokens.accessToken,
      ownAppCredentialId:
        match.binding.type === "metaOwnApp" ? match.binding.credentialId : null,
      inTransaction: (tx) =>
        publishDestinationService.captureInboxScopes(
          {
            grantedScopes: match.grantedScopes,
            inboxId: row.inboxId,
            publisherKey: "facebook",
            workspaceId: input.workspaceId,
          },
          tx,
        ),
    })
  } catch (err) {
    // One Page must not abort the Pages after it: the quota is the expected
    // refusal, anything else is logged and reported as failed.
    if (
      err instanceof ChatbotXException &&
      err.code === "channelLimitReached"
    ) {
      return { outcome: "quotaExceeded", conflictReason: null }
    }
    logger.error(
      { err, integrationId: row.id, workspaceId: input.workspaceId },
      "Messenger System User token update failed for a Page",
    )
    return { outcome: "failed", conflictReason: null }
  }
  if (!replaced.replaced) {
    return { outcome: "conflict", conflictReason: replaced.reason }
  }
  try {
    await subscribePageToAppWebhook({
      pageId: row.pageId,
      accessToken: candidate.auth.tokens.accessToken,
      version: match.credential.version,
      subscribedFields: (
        await resubscribeFields({
          match,
          accessToken: candidate.auth.tokens.accessToken,
        })
      ).join(","),
      includeMarketingMessages: true,
    })
  } catch (err) {
    logger.warn(
      { err, integrationId: row.id, workspaceId: input.workspaceId },
      "Messenger webhook re-subscription failed after a System User token update",
    )
    return { outcome: "subscriptionFailed", conflictReason: null }
  }
  return { outcome: "updated", conflictReason: null }
}
