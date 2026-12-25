import "server-only"

import type { ConnectSessionActor } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  connectSystemUserPages,
  previewSystemUserPages,
  type SystemUserFollowUps,
  type SystemUserPrecheck,
  startSystemUserPickerSession,
} from "@chatbotx.io/connections/messenger-system-user-connect"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import type {
  SystemUserConnectResult,
  SystemUserPreviewResult,
} from "../schema/system-user"
import {
  type MessengerFollowUpContext,
  resolveMessengerFollowUpContext,
  runMessengerFollowUps,
} from "./messenger-follow-ups"
import { canManageOwnMetaApp, saveOwnMetaApp } from "./own-meta-app"

/** The picker's page for a connect session. */
const SELECT_PAGE_PATH = (sessionId: string) =>
  `/channels/messenger/select?session=${sessionId}`

/** The callback a Page's auth records; a System User Page never uses it (nothing to exchange or refresh), so the platform one is stored. */
const MESSENGER_CALLBACK_PATH = "/integrations/messenger/callback"

/** The callback every System User auth is written with: a connect's candidates and a token update's replacement alike. */
export const buildMessengerCallbackUrl = (): Promise<string> =>
  buildProviderCallbackUrl({ userId: null }, MESSENGER_CALLBACK_PATH)

/** The same gates as the other channel connects: the tenant may not hide Messenger. */
const precheck: SystemUserPrecheck = (workspaceId) =>
  assertChannelCreatable(workspaceId, "messenger")

/**
 * Messenger's follow-ups for one call. The workspace and branding context is
 * read once for the whole call, on first use: a failure to read it is each
 * connected Page's `followUpFailed` warning, never a failed connect.
 */
const messengerFollowUpsFor = (workspaceId: string): SystemUserFollowUps => {
  let context: Promise<MessengerFollowUpContext> | undefined
  return async (row) => {
    context ??= resolveMessengerFollowUpContext(workspaceId)
    await runMessengerFollowUps({ session: await context, row })
  }
}

/** The app a `metaTokenForAnotherApp` refusal names, when it does. */
const tokenAppOf = (err: unknown): string | undefined => {
  if (
    !(err instanceof ChatbotXException) ||
    err.code !== "metaTokenForAnotherApp"
  ) {
    return
  }
  const { appId } = err.data ?? {}
  return typeof appId === "string" ? appId : undefined
}

type OwnAppCaller = {
  workspace: Parameters<typeof canManageOwnMetaApp>[0]["workspace"]
  /** The person the call acts as; none for a credential that is no one in particular (a workspace API token). */
  userId: string | undefined
}

/**
 * Runs a token check WhatsApp-manual style: a token of an app the account has
 * not saved yet adds that app as the account's own Meta app, by its id alone,
 * for whoever may (the owner, on the cloud edition: `canManageOwnMetaApp`);
 * everyone else gets the refusal naming the app. That save is the one thing
 * the check writes, and it is not undone when the re-check after it fails
 * (matching reads the saved app, so it cannot run before it): callers read the
 * own app back whether or not the check succeeded. The builder's token check
 * and the public API both go through it, so an agent can add the owner's app
 * exactly as the UI does.
 */
const withOwnMetaAppBootstrap = async <T>(
  input: OwnAppCaller,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run()
  } catch (err) {
    const appId = tokenAppOf(err)
    if (
      !(
        appId &&
        input.userId &&
        canManageOwnMetaApp({
          workspace: input.workspace,
          userId: input.userId,
        })
      )
    ) {
      throw err
    }
    // An app ChatbotX already holds is not an own app: the refusal stands.
    if (!(await saveOwnMetaApp({ workspace: input.workspace, appId }))) {
      throw err
    }
    return await run()
  }
}

/** The builder's and the public API's token check (see `withOwnMetaAppBootstrap`). */
export const previewSystemUserPagesAsOwner = (
  input: OwnAppCaller & { accessToken: string },
): Promise<SystemUserPreviewResult> =>
  withOwnMetaAppBootstrap(input, () =>
    previewSystemUserPages({
      workspaceId: input.workspace.id,
      accessToken: input.accessToken,
      precheck,
    }),
  )

/** The public API's connect, with the same own-app bootstrap as the check. */
export const connectSystemUserPagesAsOwner = (
  input: OwnAppCaller & {
    actor: ConnectSessionActor
    accessToken: string
    pageIds: string[]
  },
): Promise<SystemUserConnectResult> =>
  withOwnMetaAppBootstrap(input, async () =>
    connectSystemUserPages({
      workspaceId: input.workspace.id,
      actor: input.actor,
      accessToken: input.accessToken,
      pageIds: input.pageIds,
      precheck,
      redirectUrl: await buildMessengerCallbackUrl(),
      runFollowUps: messengerFollowUpsFor(input.workspace.id),
    }),
  )

/** The builder picker's start (see `startSystemUserPickerSession`). */
export const startSystemUserConnectSession = async (input: {
  workspaceId: string
  userId: string
  accessToken: string
}): Promise<{ selectPath: string }> =>
  await startSystemUserPickerSession({
    ...input,
    precheck,
    redirectUrl: await buildMessengerCallbackUrl(),
    selectPath: SELECT_PAGE_PATH,
  })
