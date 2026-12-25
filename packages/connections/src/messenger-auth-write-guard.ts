import type { AuthWriteGuard } from "@chatbotx.io/business/connection"
import {
  ChatbotXException,
  messengerSystemUserMismatchException,
  metaOwnAppChangedException,
  metaTokenForAnotherAppException,
} from "@chatbotx.io/business/errors"
import {
  findSystemUserReplaceBlocker,
  type SystemUserReplaceBlocker,
} from "@chatbotx.io/business/integration-messenger/system-user-auth"
import { platformCredentialService } from "@chatbotx.io/business/platform-credential"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  isSystemUserAuth,
  type MessengerAuthValue,
} from "@chatbotx.io/integration-messenger"
import { resolveMetaAppOwners } from "./meta-token-match"

/** The refusal each reason the one replacement rule can give maps to. */
export const BLOCKER_EXCEPTIONS = {
  appChanged: metaTokenForAnotherAppException,
  systemUserChanged: messengerSystemUserMismatchException,
} as const satisfies Record<SystemUserReplaceBlocker, () => Error>

/**
 * Messenger's {@link AuthWriteGuard}, run in the transaction of every generic
 * connect or reconnect write. Locks are taken in one order everywhere —
 * credential (shared), then the Connection row (`lockConnection`), then the Page row (`loadStored`, exclusive) — the order
 * `saveOwnerApp` and `replaceSystemUserAuth` use, so none of them can deadlock.
 * - a login never overwrites a Page holding a pasted System User token: that
 *   is `guardAuthWrite`'s generic rule (`isManualTokenAuth`), so this guard
 *   has nothing to do for an auth that is not a System User one;
 * - a System User auth must be made with an app the owner still has: their
 *   own Meta app (locked shared, current app id AND secret) or the effective
 *   Messenger app. Anything else — the app was deleted, replaced or its id
 *   changed while the picker was open — is refused;
 * - a System User auth over an existing Page obeys the one replacement rule
 *   (same app, same System User), so the picker cannot do what the token
 *   update cannot.
 */
export const messengerAuthWriteGuard: AuthWriteGuard = async ({
  tx,
  workspaceId,
  lockConnection,
  loadStored,
  incoming,
}) => {
  const next = incoming as MessengerAuthValue
  if (!isSystemUserAuth(next)) {
    return
  }
  await assertAppStillHeld({ tx, workspaceId, next })
  await lockConnection()
  const stored = await loadStored()
  const blocker = stored ? findSystemUserReplaceBlocker(stored, next) : null
  if (blocker) {
    throw BLOCKER_EXCEPTIONS[blocker]()
  }
}

/** The app `next` was made with is still the owner's own app (same id and secret, locked) or their effective Messenger app. */
const assertAppStillHeld = async (input: {
  tx: DatabaseClient
  workspaceId: string
  next: MessengerAuthValue
}): Promise<void> => {
  const { tx, next } = input
  // A workspace that no longer has an owner holds no app either.
  const owners = await resolveMetaAppOwners(input.workspaceId).catch(
    (err: unknown) => {
      if (err instanceof ChatbotXException && err.code === "notFound") {
        throw metaOwnAppChangedException()
      }
      throw err
    },
  )
  const ownApp = await platformCredentialService.findOwnerApp({
    ownerId: owners.accountOwnerId,
    tx,
  })
  if (ownApp?.config.clientId === next.clientId) {
    const locked = await platformCredentialService.lockOwnerAppShared({
      credentialId: ownApp.id,
      tx,
    })
    if (
      locked?.clientId !== next.clientId ||
      locked.clientSecret !== next.clientSecret
    ) {
      throw metaOwnAppChangedException()
    }
    return
  }
  const effective = await platformCredentialService.resolveForOwner({
    ownerId: owners.credentialOwnerId,
    type: "messenger",
    tx,
    strict: true,
  })
  if (effective?.config.clientId !== next.clientId) {
    throw metaOwnAppChangedException()
  }
}
