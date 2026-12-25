import {
  type ConnectSessionActor,
  connectSessionService,
} from "@chatbotx.io/business/connect-session"
import { messengerIntegrationService } from "@chatbotx.io/business/integration-messenger/service"
import type {
  ConnectedWhere,
  ConnectSessionOutcome,
  SystemUserAppSource,
  SystemUserConnectOutcome,
  SystemUserConnectWarning,
  SystemUserPageUnavailableReason,
} from "@chatbotx.io/database/partials"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import { buildSystemUserCandidates } from "@chatbotx.io/integration-messenger"
import { missingOptionalScopes } from "@chatbotx.io/integration-messenger/scopes"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import { connectTargets } from "./connect-targets"
import { findConnectedWhere } from "./connected-where"
import { logger } from "./logger"
import {
  matchTokenApp,
  pagesOfMatch,
  SYSTEM_USER_UNAVAILABLE_OUTCOME_BY_REASON,
  type SystemUserListedPage,
} from "./messenger-system-user"
import { startSystemUserSession } from "./messenger-system-user-session"
import { describeTokenApp, type MatchedTokenApp } from "./meta-token-match"

/** Follow-ups talk to Meta once or twice per Page: a few at a time. */
const FOLLOW_UP_CONCURRENCY = 3

/** The gate every System User connect passes first (the tenant may not hide Messenger): the app's own channel check, run for the workspace. */
export type SystemUserPrecheck = (workspaceId: string) => Promise<void>

/** Messenger's post-connect work for one connected Page (the app's follow-ups); it throws when it fails. */
export type SystemUserFollowUps = (
  row: IntegrationMessengerModel,
) => Promise<void>

type TokenDetails = {
  app: { appId: string; source: SystemUserAppSource }
  systemUserId: string
  tokenExpiresAt: number | null
  grantedScopes: string[] | null
}

export type SystemUserPreviewPage = {
  pageId: string
  name: string
  selectable: boolean
  unavailableReason: SystemUserPageUnavailableReason | null
  connectedWhere: ConnectedWhere | null
  integrationId: string | null
}

export type SystemUserPreviewResult = TokenDetails & {
  mode: "preview"
  missingOptionalScopes: string[] | null
  pages: SystemUserPreviewPage[]
}

export type SystemUserConnectedPage = {
  pageId: string
  name: string
  outcome: SystemUserConnectOutcome
  warning: SystemUserConnectWarning | null
  integrationId: string | null
  failureReason: ConnectSessionOutcome["reason"] | null
  detail: string | null
}

export type SystemUserConnectResult = TokenDetails & {
  mode: "connect"
  pages: SystemUserConnectedPage[]
}

type TokenPages = {
  match: MatchedTokenApp<SystemUserListedPage>
  pages: SystemUserListedPage[]
}

/**
 * The shared first half of every System User connect: the same gates as the
 * other channel connects, the account the Page would belong to, which of its
 * Meta apps the token was issued to, and the Pages that token reaches.
 * Persists nothing.
 */
const loadTokenPages = async (input: {
  workspaceId: string
  accessToken: string
  precheck: SystemUserPrecheck
}): Promise<TokenPages> => {
  await input.precheck(input.workspaceId)
  const match = await matchTokenApp({
    workspaceId: input.workspaceId,
    accessToken: input.accessToken,
  })
  const pages = await pagesOfMatch(match, input.accessToken)
  return { match, pages }
}

/** Why a listed Page cannot be used with the token, by the one provider-reason map. */
const unavailableReasonOf = (
  page: SystemUserListedPage,
): SystemUserPageUnavailableReason | null =>
  page.unavailableReason
    ? SYSTEM_USER_UNAVAILABLE_OUTCOME_BY_REASON[page.unavailableReason]
    : null

const tokenDetailsOf = (
  match: MatchedTokenApp<SystemUserListedPage>,
): TokenDetails => ({
  app: describeTokenApp(match),
  systemUserId: match.systemUserId,
  tokenExpiresAt: match.token.expiresAt,
  grantedScopes: match.grantedScopes,
})

/**
 * What a pasted System User token can connect, without saving anything: the
 * app it belongs to, its permissions and every Page it reaches with whether
 * this workspace has it. Backs the public preview and the builder's token
 * check.
 */
export const previewSystemUserPages = async (input: {
  workspaceId: string
  accessToken: string
  precheck: SystemUserPrecheck
}): Promise<SystemUserPreviewResult> => {
  const { match, pages } = await loadTokenPages(input)
  const pageIds = pages.map((page) => page.id)
  // The same rule the picker applies, so a Page the preview calls selectable is one a connect accepts.
  const connectedWhere = await findConnectedWhere({
    provider: "messenger",
    workspaceId: input.workspaceId,
    sourceIds: pageIds,
  })
  const integrationIds = await messengerIntegrationService.findIdsByPageIds({
    workspaceId: input.workspaceId,
    pageIds: pageIds.filter(
      (pageId) => connectedWhere.get(pageId) === "this_workspace",
    ),
  })
  const granted = match.grantedScopes
  return {
    mode: "preview",
    ...tokenDetailsOf(match),
    missingOptionalScopes: granted ? missingOptionalScopes(granted) : null,
    pages: pages.map((page) => {
      const unavailableReason = unavailableReasonOf(page)
      const where = connectedWhere.get(page.id) ?? null
      return {
        pageId: page.id,
        name: page.name,
        selectable: unavailableReason === null && where === null,
        unavailableReason,
        connectedWhere: where,
        integrationId: integrationIds.get(page.id) ?? null,
      }
    }),
  }
}

/**
 * Candidates of the Pages that may be connected, as a session's picker
 * targets: only these Pages are selectable and only their own tokens are
 * stored (encrypted, in the session), never the System User token.
 */
const buildCandidates = (input: {
  match: MatchedTokenApp<SystemUserListedPage>
  pages: SystemUserListedPage[]
  redirectUrl: string
}) =>
  buildSystemUserCandidates({
    credential: input.match.credential,
    redirectUrl: input.redirectUrl,
    systemUserId: input.match.systemUserId,
    pages: input.pages,
  })

/** Ends a connect session best-effort: the connect's own outcome is what the caller needs. */
const endSession = async (end: () => Promise<unknown>): Promise<void> => {
  try {
    await end()
  } catch (err) {
    logger.error({ err }, "Failed to close a System User connect session")
  }
}

/**
 * The builder picker's start: validates the token like the preview, then
 * creates a `ConnectSession` listing every Page the token reaches, so the
 * existing picker and its connect route work unchanged. The session belongs to
 * the signed-in user (the picker checks it) and its owner is the workspace
 * owner, whose own Meta app (or the platform's) the token matched. A token
 * that reaches no Page fails with `connectionNoCandidates`. `selectPath` is
 * where the app's picker lives for a session id.
 */
export const startSystemUserPickerSession = async (input: {
  workspaceId: string
  userId: string
  accessToken: string
  precheck: SystemUserPrecheck
  redirectUrl: string
  selectPath: (sessionId: string) => string
}): Promise<{ selectPath: string }> => {
  const { match, pages } = await loadTokenPages(input)
  const session = await startSystemUserSession({
    workspaceId: input.workspaceId,
    platformOwnerId: match.credentialOwnerId,
    candidates: buildCandidates({
      match,
      pages,
      redirectUrl: input.redirectUrl,
    }),
    actorUserId: input.userId,
  })
  const selectPath = input.selectPath(session.id)
  try {
    await connectSessionService.updateReturnUrl({
      id: session.id,
      returnUrl: selectPath,
    })
  } catch (err) {
    await endSession(() =>
      connectSessionService.cancel({
        id: session.id,
        workspaceId: input.workspaceId,
      }),
    )
    throw err
  }
  return { selectPath }
}

type PageOutcomeFields = Pick<SystemUserConnectedPage, "pageId" | "name"> &
  Partial<Omit<SystemUserConnectedPage, "pageId" | "name" | "outcome">>

const pageResult = (
  outcome: SystemUserConnectOutcome,
  fields: PageOutcomeFields,
): SystemUserConnectedPage => ({
  warning: null,
  integrationId: null,
  failureReason: null,
  detail: null,
  ...fields,
  outcome,
})

type FollowUpResult = Pick<SystemUserConnectedPage, "integrationId" | "warning">

/**
 * Messenger's follow-ups for a connected Page. They never fail the connect:
 * a failure (or a Page row that cannot be read back) is the Page's
 * `followUpFailed` warning, the Page itself stays connected.
 */
const runFollowUpsFor = async (input: {
  workspaceId: string
  inboxId: string
  runFollowUps: SystemUserFollowUps
}): Promise<FollowUpResult> => {
  let row: IntegrationMessengerModel
  try {
    row = await messengerIntegrationService.findByInboxId(input.inboxId)
  } catch (err) {
    logger.error(
      { err, workspaceId: input.workspaceId, inboxId: input.inboxId },
      "System User page follow-ups could not run",
    )
    return { integrationId: null, warning: "followUpFailed" }
  }
  try {
    await input.runFollowUps(row)
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId, integrationId: row.id },
      "Messenger connect follow-up failed after a System User page was connected",
    )
    return { integrationId: row.id, warning: "followUpFailed" }
  }
  return { integrationId: row.id, warning: null }
}

const toRefusedPageResult = (
  page: SystemUserListedPage,
  outcome: ConnectSessionOutcome | undefined,
  scope: ConnectedWhere | undefined,
  integrationId: string | undefined,
): SystemUserConnectedPage => {
  const fields = { pageId: page.id, name: page.name }
  switch (outcome?.status) {
    case "duplicated":
      return scope === "other_workspace"
        ? pageResult("connectedInAnotherWorkspace", fields)
        : pageResult("alreadyConnected", {
            ...fields,
            integrationId: integrationId ?? null,
          })
    case "limitReached":
      return pageResult("quotaExceeded", fields)
    default:
      return pageResult("failed", {
        ...fields,
        failureReason: outcome?.reason ?? "unknown",
        detail: outcome?.detail ?? null,
      })
  }
}

const toPageResults = async (input: {
  workspaceId: string
  pages: SystemUserListedPage[]
  result: Awaited<ReturnType<typeof connectTargets>>
  runFollowUps: SystemUserFollowUps
}): Promise<SystemUserConnectedPage[]> => {
  const { workspaceId, pages, result } = input
  const connectionById = new Map(
    result.connections.map((connection) => [connection.id, connection]),
  )
  const scopeByTarget = new Map(
    result.session.targets.map((target) => [
      target.id,
      target.alreadyConnected,
    ]),
  )
  const outcomeByTarget = new Map(
    result.outcomes.map((outcome) => [outcome.targetId, outcome]),
  )
  const duplicatedHere = pages.filter(
    (page) =>
      outcomeByTarget.get(page.id)?.status === "duplicated" &&
      scopeByTarget.get(page.id) !== "other_workspace",
  )
  // One query for every already-connected Page, not one per Page.
  const integrationIds = await messengerIntegrationService.findIdsByPageIds({
    workspaceId,
    pageIds: duplicatedHere.map((page) => page.id),
  })
  const results = await mapWithConcurrency(
    pages,
    FOLLOW_UP_CONCURRENCY,
    async (page): Promise<SystemUserConnectedPage> => {
      const outcome = outcomeByTarget.get(page.id)
      const connection = outcome?.connectionId
        ? connectionById.get(outcome.connectionId)
        : undefined
      if (outcome?.status !== "connected" || !connection) {
        return toRefusedPageResult(
          page,
          outcome,
          scopeByTarget.get(page.id),
          integrationIds.get(page.id),
        )
      }
      const followUp = connection.inboxId
        ? await runFollowUpsFor({
            workspaceId,
            inboxId: connection.inboxId,
            runFollowUps: input.runFollowUps,
          })
        : { integrationId: null, warning: "followUpFailed" as const }
      return pageResult("connected", {
        pageId: page.id,
        name: page.name,
        integrationId: followUp.integrationId,
        // A subscription failure is the more actionable of the two.
        warning:
          connection.status === "degraded"
            ? "subscriptionFailed"
            : followUp.warning,
      })
    },
  )
  // Only the connected branch can still reject (the refused one is pure), and
  // that Page is already connected: it must not turn the call into a failure,
  // so it only loses its follow-ups.
  return results.map((settled, index) => {
    if (settled.status === "fulfilled") {
      return settled.value
    }
    const page = pages[index] as SystemUserListedPage
    logger.error(
      { err: settled.reason, workspaceId },
      "System User page result could not be built",
    )
    return pageResult("connected", {
      pageId: page.id,
      name: page.name,
      warning: "followUpFailed",
    })
  })
}

/**
 * Connects the chosen Pages. Starts a session holding only those Pages, runs
 * the generic `connectTargets` (duplicate, quota, reconnect-state and webhook
 * checks), then Messenger's own follow-ups. The session ends whatever happens
 * after it started: closed once `connectTargets` returned, cancelled when any
 * step throws, so no candidate secret outlives the call.
 */
const connectSystemUserListedPages = async (input: {
  workspaceId: string
  actor: ConnectSessionActor
  match: MatchedTokenApp<SystemUserListedPage>
  pages: SystemUserListedPage[]
  redirectUrl: string
  runFollowUps: SystemUserFollowUps
}): Promise<SystemUserConnectedPage[]> => {
  const { workspaceId, pages } = input
  const session = await startSystemUserSession({
    workspaceId,
    platformOwnerId: input.match.credentialOwnerId,
    candidates: buildCandidates({
      match: input.match,
      pages,
      redirectUrl: input.redirectUrl,
    }),
    ...input.actor,
  })
  try {
    const result = await connectTargets({
      sessionId: session.id,
      workspaceId,
      targetIds: pages.map((page) => page.id),
      actorUserId: input.actor.actorUserId,
    })
    // Pages left unconnected (a duplicate, a refusal) must not keep their
    // tokens in the session either: close it whatever the outcomes were.
    await endSession(() =>
      connectSessionService.completeSelection({ id: session.id, workspaceId }),
    )
    return await toPageResults({
      workspaceId,
      pages,
      result,
      runFollowUps: input.runFollowUps,
    })
  } catch (err) {
    await endSession(() =>
      connectSessionService.cancel({ id: session.id, workspaceId }),
    )
    throw err
  }
}

/**
 * The public API's connect: validates the token like the preview, then
 * connects exactly the requested Pages and reports one outcome per distinct
 * Page id, in request order. A Page the token cannot use is reported, never
 * thrown, so one bad id does not undo the rest.
 */
export const connectSystemUserPages = async (input: {
  workspaceId: string
  actor: ConnectSessionActor
  accessToken: string
  pageIds: string[]
  precheck: SystemUserPrecheck
  redirectUrl: string
  runFollowUps: SystemUserFollowUps
}): Promise<SystemUserConnectResult> => {
  const pageIds = [...new Set(input.pageIds)]
  const { match, pages } = await loadTokenPages(input)
  const listed = new Map(pages.map((page) => [page.id, page]))

  const unavailable = new Map<string, SystemUserConnectedPage>()
  const connectable: SystemUserListedPage[] = []
  for (const pageId of pageIds) {
    const page = listed.get(pageId)
    if (!page) {
      unavailable.set(pageId, pageResult("notListed", { pageId, name: pageId }))
      continue
    }
    const reason = unavailableReasonOf(page)
    if (reason) {
      unavailable.set(pageId, pageResult(reason, { pageId, name: page.name }))
    } else {
      connectable.push(page)
    }
  }

  const connectedPages =
    connectable.length > 0
      ? await connectSystemUserListedPages({
          workspaceId: input.workspaceId,
          actor: input.actor,
          match,
          pages: connectable,
          redirectUrl: input.redirectUrl,
          runFollowUps: input.runFollowUps,
        })
      : []
  const resultByPage = new Map([
    ...unavailable,
    ...connectedPages.map((result) => [result.pageId, result] as const),
  ])
  return {
    mode: "connect",
    ...tokenDetailsOf(match),
    pages: pageIds.flatMap((pageId) => {
      const result = resultByPage.get(pageId)
      return result ? [result] : []
    }),
  }
}
