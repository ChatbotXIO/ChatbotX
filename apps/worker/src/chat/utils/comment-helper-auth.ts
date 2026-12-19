import {
  classifyHelperFailure,
  facebookPageHelperAccountService,
  NO_USABLE_HELPER_ACCOUNT_CODE,
} from "@chatbotx.io/business"
import { channelTypes } from "@chatbotx.io/database/partials"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { logger } from "../../lib/logger"

/**
 * Most helper accounts one send tries before giving up on helpers, so a page
 * with many broken accounts cannot hold a job for long.
 */
const MAX_HELPER_ATTEMPTS = 3

/**
 * `automation` = a comment automation's reply or like (follows the page's main
 * switch). `manual` = a comment reply someone typed in the Inbox or sent
 * through the API (also needs the "Inbox replies" switch).
 */
export type CommentHelperSource = "automation" | "manual"

type ContextWithAuth = { auth: unknown }

/** `ctx` with its page token replaced; every other field (page id, version) kept. */
function withPageToken<C extends ContextWithAuth>(
  ctx: C,
  accessToken: string,
): C {
  const auth = ctx.auth as { tokens?: Record<string, unknown> }
  return {
    ...ctx,
    auth: { ...auth, tokens: { ...auth.tokens, accessToken } },
  }
}

const noUsableHelperError = () =>
  new ChannelError(
    "No helper account can answer comments on this page right now, and sending with the page's own account is turned off. Reconnect or add a helper account, or turn on the fallback.",
    ChannelErrorCategory.PERMISSION_DENIED,
    { code: NO_USABLE_HELPER_ACCOUNT_CODE },
  )

/**
 * Runs one public comment call (reply or like) of a Messenger page with a
 * helper account's page token instead of the page admin's, when the page
 * turned helpers on.
 *
 * A helper Facebook refused (expired token, lost role, rate limit) is rested or
 * retired and the call is tried once more with the next one: a refusal means
 * nothing was posted, so this cannot double-post. Any other failure (bad
 * payload, deleted comment, network) is rethrown unchanged — another account
 * would fail the same way, and a network error may have posted.
 *
 * With no usable helper the call goes out with the page's own token only when
 * the page allows that fallback; otherwise it fails without calling Facebook.
 */
export async function runWithCommentHelper<
  C extends ContextWithAuth,
  T,
>(props: {
  workspaceId: string
  inboxId: string
  channel: string
  source: CommentHelperSource
  ctx: C
  send: (ctx: C) => Promise<T>
}): Promise<T> {
  const { ctx, send } = props
  if (props.channel !== channelTypes.enum.messenger) {
    return await send(ctx)
  }
  const page = await facebookPageHelperAccountService.findSendSettings({
    workspaceId: props.workspaceId,
    inboxId: props.inboxId,
  })
  if (
    !page?.commentHelperEnabled ||
    (props.source === "manual" && !page.commentHelperForInboxReplies)
  ) {
    return await send(ctx)
  }

  const tried: string[] = []
  while (tried.length < MAX_HELPER_ATTEMPTS) {
    const helper = await facebookPageHelperAccountService.pickForSend({
      inboxId: props.inboxId,
      excludeIds: tried,
    })
    if (!helper) {
      break
    }
    try {
      const result = await send(withPageToken(ctx, helper.accessToken))
      logger.info(
        {
          helperAccountId: helper.id,
          inboxId: props.inboxId,
          source: props.source,
        },
        "Comment call sent with a helper account",
      )
      return result
    } catch (err) {
      const failure =
        err instanceof ChannelError ? classifyHelperFailure(err) : null
      if (!failure) {
        throw err
      }
      tried.push(helper.id)
      await facebookPageHelperAccountService.reportFailure({
        id: helper.id,
        status: failure,
        message: err instanceof Error ? err.message : String(err),
      })
      logger.warn(
        {
          err,
          helperAccountId: helper.id,
          inboxId: props.inboxId,
          status: failure,
        },
        "Facebook refused a helper account; trying the next one",
      )
    }
  }

  if (page.commentHelperFallbackToMainToken) {
    logger.info(
      { inboxId: props.inboxId, tried: tried.length },
      "No usable helper account; sending with the page's own token",
    )
    return await send(ctx)
  }
  throw noUsableHelperError()
}
