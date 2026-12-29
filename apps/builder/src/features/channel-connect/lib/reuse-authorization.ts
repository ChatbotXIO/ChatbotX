import { userService } from "@chatbotx.io/business"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { connectionService, failSession } from "@chatbotx.io/connections"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import { authAccountRepository } from "@chatbotx.io/database/repositories"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import type { AuthValue, ReuseAuthorization } from "@chatbotx.io/sdk"
import { logger } from "@/lib/log"

type ReuseAuthorizationOutcome =
  | { type: "redirect"; url: string }
  | { type: "continue" }

type ReuseAuthorizationContext = {
  provider: IntegrationType
  userId: string
  platformOwnerId: string
  /** Called only once a token is reusable, so a first connect creates its workspace only when it needs one. */
  resolveTargetWorkspace: () => Promise<WorkspaceModel>
  callbackUrl: string
  credential: Record<string, unknown>
  /** The provider's declaration (`ConnectionProvider.reuseAuthorization`). */
  reuseAuthorization: ReuseAuthorization<AuthValue, unknown>
  selectPath: (sessionId: string) => string
}

/**
 * Where a token that may skip the provider's consent dialog is read from, in
 * order: the user's saved grant, then their sign-in login token. A source
 * yields the token only when it was granted to the credential's own app.
 */
type ReuseTokenSource = {
  label: string
  /** The token already is the user's saved grant, so listing it must not save it again. */
  isSavedGrant: boolean
  read: (context: ReuseAuthorizationContext) => Promise<string | null>
}

const REUSE_TOKEN_SOURCES: readonly ReuseTokenSource[] = [
  {
    label: "saved grant",
    isSavedGrant: true,
    read: async ({ userId, provider, credential }) => {
      const saved = await userService.findReusableAuthorization({
        userId,
        provider,
      })
      if (!saved) {
        return null
      }
      if (saved.clientId !== credential.clientId) {
        logger.info(
          { userId, provider },
          "Saved authorization was granted to another app; skipping the reuse check",
        )
        return null
      }
      return saved.accessToken
    },
  },
  {
    label: "sign-in login",
    isSavedGrant: false,
    read: async ({ userId, reuseAuthorization }) => {
      if (!reuseAuthorization.signInProviderId) {
        return null
      }
      const account = await authAccountRepository.findByUserAndProvider({
        userId,
        providerId: reuseAuthorization.signInProviderId,
      })
      return account?.accessToken ?? null
    },
  },
]

/**
 * Listing failures after which the shared flow has already failed the session
 * and only the provider's own consent dialog can help: the token reaches no
 * account, or the provider rejected it while listing.
 */
const OAUTH_ONLY_LISTING_FAILURES: ReadonlySet<string> = new Set([
  "connectionNoCandidates",
  "connectionCredentialsRejected",
])

/**
 * Mints a session from an already-granted token and attaches its accounts, so
 * "Add" lands on the picker with no consent dialog. A picker with nothing
 * selectable would loop back here through the same token, so that case cancels
 * the session (clearing its stored auth) and continues to the dialog, where
 * the person can grant more. A listing that finds no account or is rejected
 * (the session is already failed) continues to the dialog too. Any other
 * failure cleans the session up and propagates.
 */
async function openPickerWithToken(
  context: ReuseAuthorizationContext,
  accessToken: string,
  recordAuthorization: boolean,
): Promise<ReuseAuthorizationOutcome> {
  const { provider, userId, platformOwnerId, reuseAuthorization } = context
  const workspace = await context.resolveTargetWorkspace()
  const { session } = await connectSessionService.create({
    workspaceId: workspace.id,
    provider,
    purpose: "connect",
    actorUserId: userId,
    platformOwnerId,
    // No OAuth round trip: the grant is already held.
    bindToBrowser: false,
  })

  try {
    const attached = await connectionService.listAndAttachCandidates(
      session,
      reuseAuthorization.buildAuth({
        accessToken,
        credential: context.credential,
        callbackUrl: context.callbackUrl,
      }),
      // This request is the signed-in actor's own, so what it saves is verified.
      { recordAuthorization, verifiedActor: true },
    )
    if (attached.targets.some((target) => target.selectable)) {
      return { type: "redirect", url: context.selectPath(session.id) }
    }
  } catch (err) {
    if (
      err instanceof ChatbotXException &&
      OAUTH_ONLY_LISTING_FAILURES.has(err.code)
    ) {
      logger.info(
        { workspaceId: workspace.id, sessionId: session.id, provider },
        "Reused authorization listed no usable account; falling back to OAuth",
      )
      return { type: "continue" }
    }
    await failSession(
      { id: session.id, workspaceId: workspace.id, provider },
      "internal_error",
    )
    throw err
  }

  logger.info(
    { workspaceId: workspace.id, sessionId: session.id, provider },
    "Reused authorization listed no selectable account; falling back to OAuth",
  )
  await connectSessionService
    .cancel({ id: session.id, workspaceId: workspace.id })
    .catch((err: unknown) =>
      logger.warn(
        { err, workspaceId: workspace.id, sessionId: session.id },
        "Failed to cancel the superseded reuse session",
      ),
    )
  return { type: "continue" }
}

/**
 * Opens the account picker from a token the person already granted, instead of
 * sending them through the provider's consent dialog again. Each source is
 * checked once (a token two sources share is not checked twice): `reusable`
 * opens the picker, `invalid` tries the next source, `unavailable` stops at
 * once (the provider could not answer, so the dialog is the safe path). Every
 * other outcome is "continue" to OAuth; reads, session and attach failures
 * propagate.
 */
export async function tryReuseAuthorization(
  context: ReuseAuthorizationContext,
): Promise<ReuseAuthorizationOutcome> {
  const checkedTokens = new Set<string>()
  for (const source of REUSE_TOKEN_SOURCES) {
    const accessToken = await source.read(context)
    if (!accessToken || checkedTokens.has(accessToken)) {
      continue
    }
    checkedTokens.add(accessToken)

    const check = await context.reuseAuthorization.checkAccessToken({
      accessToken,
      credential: context.credential,
    })
    if (check === "unavailable") {
      logger.warn(
        { provider: context.provider, source: source.label },
        "Authorization reuse check unavailable; falling back to OAuth",
      )
      return { type: "continue" }
    }
    if (check === "reusable") {
      return await openPickerWithToken(
        context,
        accessToken,
        !source.isSavedGrant,
      )
    }
  }
  return { type: "continue" }
}
