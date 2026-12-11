import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  approvalAllowsPublishing,
  type SocialPostApprovalState,
} from "@chatbotx.io/database/partials"
import { socialPostApprovalRepository } from "@chatbotx.io/database/repositories"
import { ChatbotXException, conflictException } from "../errors"

export const SOCIAL_POST_APPROVAL_NOT_ALLOWED_CODE =
  "socialPostApprovalNotAllowed"
export const NEEDS_HUMAN_APPROVAL_CODE = "needsHumanApproval"

/** The 403 for anything an API token may not do to a post a person has to decide. The message does not name the caller. */
const needsHumanApprovalException = () =>
  new ChatbotXException(
    "This post waits for a person to approve it in the Posts page, or a person already approved it: only a member can schedule, publish or change it now",
    NEEDS_HUMAN_APPROVAL_CODE,
    403,
  )

/**
 * Refuses a post that waits for a person (`pending`, `expired` or `rejected`)
 * with 403 `needsHumanApproval`, for every caller. For paths that no member may
 * take either (a post waiting for approval becoming a repeat template). The
 * paths a member may take go through {@link gateCaller} instead.
 */
export const assertApprovalAllowsPublishing = (post: {
  approvalState?: SocialPostApprovalState | null
}): void => {
  if (!approvalAllowsPublishing(post.approvalState)) {
    throw needsHumanApprovalException()
  }
}

export const ALREADY_DECIDED_CODE = "alreadyDecided"
export const alreadyDecidedException = () =>
  conflictException("Someone already decided this post", ALREADY_DECIDED_CODE)

/**
 * Who decides a post. A decision is a person's: an API token and the AI have
 * no kind here, so a function that takes {@link ApprovalDecider} cannot be
 * handed one honestly. This is a type, not a security boundary: any code can
 * build a `member` object. The real guard is that the approve and reject
 * operations exist only in the private router (Task 29), behind a signed-in
 * member. `system` is the expiry job and may make only the transitions marked
 * so below.
 */
export type MemberActor = { kind: "member"; userId: string }
export type ApprovalDecider = MemberActor | { kind: "system" }

type Transition = {
  by: ApprovalDecider["kind"]
  from: SocialPostApprovalState
  to: SocialPostApprovalState
}

/**
 * Every move an approval state may make, and who may make it. `approved` is
 * final and nothing goes back to `pending`.
 */
const APPROVAL_TRANSITIONS: readonly Transition[] = [
  { by: "member", from: "pending", to: "approved" },
  { by: "member", from: "pending", to: "rejected" },
  { by: "system", from: "pending", to: "expired" },
  { by: "member", from: "expired", to: "approved" },
  { by: "member", from: "expired", to: "rejected" },
  { by: "member", from: "rejected", to: "approved" },
]

const isAllowedApprovalTransition = (props: Transition): boolean =>
  APPROVAL_TRANSITIONS.some(
    (allowed) =>
      allowed.from === props.from &&
      allowed.to === props.to &&
      allowed.by === props.by,
  )

/**
 * One conditional UPDATE of the state, for a caller that holds the post's row
 * lock in `tx` (the decision and the run's ledger row are written in that same
 * transaction). Throws when the move is not in the table or the decider may
 * not make it; `false` when the post was no longer in `from`, so the caller
 * answers "already decided".
 */
export const applyApprovalTransition = async (
  tx: DatabaseClient,
  input: {
    decider: ApprovalDecider
    from: SocialPostApprovalState
    id: string
    to: SocialPostApprovalState
    workspaceId: string
  },
): Promise<boolean> => {
  const { decider, from, to } = input
  if (!isAllowedApprovalTransition({ by: decider.kind, from, to })) {
    throw conflictException(
      `A post cannot go from ${from} to ${to} that way`,
      SOCIAL_POST_APPROVAL_NOT_ALLOWED_CODE,
    )
  }
  return await socialPostApprovalRepository.applyTransition(
    {
      from,
      id: input.id,
      to,
      workspaceId: input.workspaceId,
    },
    tx,
  )
}

/**
 * Who asks for a change to a post: a signed-in member (the Posts page), or an
 * API token. Plain data set by the handler as a constant, never read from the
 * request. A service function that is not given a caller treats it as an API
 * token, the most restrictive, so a forgotten argument fails closed.
 */
export type PostCaller = MemberActor | { kind: "apiToken" }
export const API_TOKEN_CALLER: PostCaller = { kind: "apiToken" }

/** What a caller asks to change: the content (text, files, destinations), a time to publish, a publish now, or the planned time of a draft. */
export type PostChange = "content" | "plannedTime" | "publish" | "schedule"

export const APPROVAL_REQUIRED_CODE = "approvalRequired"

/** 409 for a member who tries to schedule or publish a waiting post some other way: approving has one path, with all its checks. */
const approvalRequiredException = () => {
  const error = conflictException(
    "This post waits for approval: it cannot be scheduled or published until it is approved",
    APPROVAL_REQUIRED_CODE,
  )
  error.data = {
    fix: "Approve it with the approve action of the Posts page (`privateApproveSocialPostAPI`: POST `/workspaces/{workspaceId}/social-posts/{id}/approve`, sending `expectedUpdatedAt`); that schedules it at its planned time or the time you pick.",
  }
  return error
}

/**
 * Whether `caller` may make `change` to a post in `state`:
 * - an ordinary post (`null`) takes any change from anyone;
 * - while `pending`, `expired` or `rejected`, anyone may edit the content (the
 *   person approves what they then see). Scheduling, rescheduling and
 *   publishing are never a side effect that approves: a member gets 409
 *   `approvalRequired` (approve it with `socialPostApprovalService.approve`,
 *   the one path that checks the version seen, the product facts and the
 *   time), a token 403 `needsHumanApproval`. Moving the planned time is a
 *   member's only (`"moveSlot"`: the slot moves with it);
 * - once `approved`, only a member may change anything: a token could
 *   otherwise change what a person approved. 403 `needsHumanApproval`.
 */
export const gateCaller = (
  state: SocialPostApprovalState | null | undefined,
  caller: PostCaller,
  change: PostChange,
): "moveSlot" | "ok" => {
  if (!state) {
    return "ok"
  }
  if (state === "approved") {
    if (caller.kind === "member") {
      return "ok"
    }
    throw needsHumanApprovalException()
  }
  if (change === "content") {
    return "ok"
  }
  if (caller.kind === "apiToken") {
    throw needsHumanApprovalException()
  }
  if (change === "plannedTime") {
    return "moveSlot"
  }
  throw approvalRequiredException()
}

/**
 * The approval itself, for `socialPostApprovalService.approve`: in its
 * transaction, under the post's lock, the state becomes `approved` (who and
 * when stored) and the run's ledger row `approved`. If anything after it
 * fails (scheduling), the whole transaction, this included, rolls back.
 */
export const approveInTx = async (
  tx: DatabaseClient,
  input: {
    from: SocialPostApprovalState
    id: string
    member: MemberActor
    workspaceId: string
  },
): Promise<void> => {
  const { id, workspaceId } = input
  const moved = await applyApprovalTransition(tx, {
    decider: input.member,
    from: input.from,
    id,
    to: "approved",
    workspaceId,
  })
  if (!moved) {
    throw alreadyDecidedException()
  }
  await socialPostApprovalRepository.setRunOutcome(
    { outcome: "approved", socialPostIds: [id], workspaceId },
    tx,
  )
}
