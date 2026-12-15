import type { CommentReply } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { ChatbotXException } from "../errors"
import { inboxService } from "../inbox/service"
import { encodeRef } from "../referral/utils"
import { listAutomationAccounts } from "./account-scope"
import { commentAutomationService } from "./service"

/** How long a test link works after it is made, and once only. */
export const COMMENT_AUTOMATION_TEST_LINK_TTL_SECONDS = 15 * 60

/** What a test link carries, kept server-side: the ref in the URL is only a random key to it. */
export type CommentAutomationTestToken = {
  workspaceId: string
  automationId: string
  inboxId: string
  replyRuleId: string | null
}

/** Why a test link cannot be made, as the API declares them. */
export const commentAutomationTestLinkErrors = {
  replyRuleNotFound: {
    code: "COMMENT_AUTOMATION_REPLY_RULE_NOT_FOUND",
    status: 422,
    message: "Reply rule not found on this automation",
  },
  privateReplyNotTestable: {
    code: "COMMENT_AUTOMATION_PRIVATE_REPLY_NOT_TESTABLE",
    status: 422,
    message: "Only a text or flow private reply can be tested on Messenger",
  },
  accountRequired: {
    code: "COMMENT_AUTOMATION_TEST_ACCOUNT_REQUIRED",
    status: 422,
    message:
      "Choose the Facebook Page to test on (inboxId): this automation answers on every Page",
  },
} as const
export type CommentAutomationTestLinkErrorReason =
  keyof typeof commentAutomationTestLinkErrors

/** A test link cannot be made for this automation as it stands. */
export class CommentAutomationTestLinkError extends ChatbotXException {
  readonly reason: CommentAutomationTestLinkErrorReason

  constructor(reason: CommentAutomationTestLinkErrorReason) {
    const { code, status, message } = commentAutomationTestLinkErrors[reason]
    super(message, code, status)
    this.reason = reason
  }
}

const tokenKey = (token: string) => `comment-automation:test-link:${token}`

/** The private reply a test sends: the rule's when one is named, else the default. */
function resolveTestedReply(
  automation: {
    privateReply: CommentReply
    replyRules: { id: string; privateReply: CommentReply }[]
  },
  replyRuleId: string | null,
): CommentReply {
  if (!replyRuleId) {
    return automation.privateReply
  }
  const rule = automation.replyRules.find((item) => item.id === replyRuleId)
  if (!rule) {
    throw new CommentAutomationTestLinkError("replyRuleNotFound")
  }
  return rule.privateReply
}

/** A text with something in it, or a flow with a flow picked. AI replies need a real comment to answer. */
function isTestableReply(reply: CommentReply): boolean {
  if (reply.type === "text") {
    return Boolean(reply.value?.trim())
  }
  return reply.type === "flow" && Boolean(reply.value)
}

/**
 * The Page the test runs on: the automation's own, or — for one that answers
 * on every Page — the one the caller names, or the only Page connected.
 */
async function resolveTestInboxId(props: {
  workspaceId: string
  automationInboxId: string | null
  requestedInboxId: string | null | undefined
}): Promise<string> {
  const accounts = await listAutomationAccounts({
    workspaceId: props.workspaceId,
    type: "messenger",
  })
  const accountIds = new Set(accounts.map((account) => account.inboxId))
  const inboxId =
    props.automationInboxId ??
    props.requestedInboxId ??
    (accounts.length === 1 ? accounts[0]?.inboxId : undefined)
  if (!(inboxId && accountIds.has(inboxId))) {
    throw new CommentAutomationTestLinkError("accountRequired")
  }
  return inboxId
}

class CommentAutomationTestLinkService {
  /**
   * A one-time `m.me` link that sends this Messenger automation's private
   * reply (or one reply rule's) to whoever opens it — the person testing, in
   * their own Messenger. Nothing is recorded: no analytics event, no
   * reply-once slot.
   */
  async create(input: {
    workspaceId: string
    automationId: string
    replyRuleId?: string | null
    inboxId?: string | null
  }): Promise<{ url: string; expiresAt: Date }> {
    const automation = await commentAutomationService.findMessengerOrFail({
      workspaceId: input.workspaceId,
      id: input.automationId,
    })
    const replyRuleId = input.replyRuleId ?? null
    const reply = resolveTestedReply(automation, replyRuleId)
    if (!isTestableReply(reply)) {
      throw new CommentAutomationTestLinkError("privateReplyNotTestable")
    }
    const inboxId = await resolveTestInboxId({
      workspaceId: input.workspaceId,
      automationInboxId: automation.inboxId,
      requestedInboxId: input.inboxId,
    })
    const inbox = await inboxService.findByIdOrFail({
      workspaceId: input.workspaceId,
      id: inboxId,
    })

    // Web Crypto, not `node:crypto`: this module is reachable from the
    // builder's router, which the Edge bundle traces.
    const token = globalThis.crypto.randomUUID().replaceAll("-", "")
    const payload: CommentAutomationTestToken = {
      workspaceId: input.workspaceId,
      automationId: automation.id,
      inboxId,
      replyRuleId,
    }
    await distributedStore.put(
      tokenKey(token),
      payload,
      COMMENT_AUTOMATION_TEST_LINK_TTL_SECONDS,
    )

    const ref = encodeRef({ type: "comment-automation-test", token })
    return {
      url: `https://m.me/${inbox.sourceId}?ref=${ref}`,
      expiresAt: new Date(
        Date.now() + COMMENT_AUTOMATION_TEST_LINK_TTL_SECONDS * 1000,
      ),
    }
  }

  /** The link's payload, removed in the same step: a second open finds nothing. */
  consume(token: string): Promise<CommentAutomationTestToken | null> {
    return distributedStore.take<CommentAutomationTestToken>(tokenKey(token))
  }
}

export const commentAutomationTestLinkService =
  new CommentAutomationTestLinkService()
