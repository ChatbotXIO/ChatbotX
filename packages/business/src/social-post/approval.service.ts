import { db } from "@chatbotx.io/database/client"
import {
  socialPostApprovalRepository,
  socialPostRepository,
  socialPostSchedulingRepository,
} from "@chatbotx.io/database/repositories"
import type { AiSeriesRunFacts } from "@chatbotx.io/utils/ai-series-schedule"
import { ChatbotXException, conflictException } from "../errors"
import {
  findStudioProduct,
  findStudioProductFacts,
  type StudioProduct,
} from "../social-post-ai/studio-product"
import {
  alreadyDecidedException,
  applyApprovalTransition,
  approveInTx,
  gateCaller,
  type MemberActor,
  type PostCaller,
  type PostChange,
} from "./approval-transitions"
import { hydratePosts } from "./hydrate"
import { emitSocialPostChanged, replaceApprovalReminder } from "./notify"
import { socialPostScheduleService } from "./schedule.service"
import { SCHEDULE_MIN_LEAD_MS } from "./schedule-policy"
import {
  SOCIAL_POST_CHANGED_MEANWHILE_CODE,
  SOCIAL_POST_PAGE_SIZE_DEFAULT,
  SOCIAL_POST_PAGE_SIZE_MAX,
  socialPostService,
} from "./service"
import type { SocialPostDto } from "./types"

export const APPROVAL_SLOT_PASSED_CODE = "approvalSlotPassed"
export const FACTS_CHANGED_CODE = "factsChanged"

/** Posts the expiry job moves in one transaction. */
export const EXPIRE_BATCH = 100

export type AwaitingApprovalState = "pending" | "expired"
export type AwaitingApprovalCursor = { approvalSlotAt: Date; id: string }
export type AwaitingApprovalPage = {
  items: (SocialPostDto & { factsChanged: FactsChange | null })[]
  nextCursor?: AwaitingApprovalCursor
}

export type ApprovalResult = { id: string; ok: boolean; reason?: string }

type PostRef = { socialPostId: string; workspaceId: string }

const slotPassed = () =>
  conflictException(
    "The time this post was planned for has passed: pick a new time to approve it",
    APPROVAL_SLOT_PASSED_CODE,
  )

/** What changed in the product a post names, as 409 `factsChanged` carries it. */
export type FactsChange = {
  available: number
  newName: string
  newPrice: string
  oldName: string
  oldPrice: string
}

/**
 * What the post said about its product against what the shop shows now
 * (`null` when the shop no longer shows it); `null` back when nothing changed.
 * The one comparison: the approval's 409 and the waiting list's warning both
 * read it.
 */
export const factsDifference = (
  written: AiSeriesRunFacts,
  now: StudioProduct | null,
): FactsChange | null => {
  if (now && now.name === written.name && now.price === written.price) {
    return null
  }
  return {
    available: now ? 1 : 0,
    newName: now?.name ?? "",
    newPrice: now?.price ?? "",
    oldName: written.name,
    oldPrice: written.price ?? "",
  }
}

const factsChange = async (
  workspaceId: string,
  written: AiSeriesRunFacts,
): Promise<ChatbotXException | null> => {
  const current = await findStudioProduct(workspaceId, written.productId)
  const data = factsDifference(written, current?.product ?? null)
  if (!data) {
    return null
  }
  const error = conflictException(
    "The product changed since this post was written. Read the post again, then approve with acknowledgeChanges",
    FACTS_CHANGED_CODE,
  )
  error.data = data
  return error
}

/**
 * A person decides a post an AI series wrote: approve it (it is scheduled for
 * its slot, or a new time) or reject it. Every method takes a `member` actor
 * and is reachable only from the private router; no API token, and not the AI,
 * can call it (invariant 23 exception). The decision, the post's schedule and
 * the run's ledger row are one transaction under the post's row lock.
 */
class SocialPostApprovalService {
  /**
   * Approves a `pending`, `expired` or `rejected` post. It is scheduled for
   * `scheduledAt`, else for its slot when that is still ahead (`pending`
   * only); a passed slot without `scheduledAt` answers 409 `approvalSlotPassed`.
   * The content is checked as stored and the usual scheduling guards apply; if
   * anything fails nothing changes. When the product's name or price differs
   * from what the post was written with, 409 `factsChanged` (old and new in
   * `data`) until called again with `acknowledgeChanges`.
   *
   * `expectedUpdatedAt` binds the decision to the version the person saw: if
   * the post was edited since (its `updatedAt` under the lock differs), 409
   * `socialPostChangedMeanwhile` and nothing changes, so a person approves
   * exactly what they read.
   */
  async approve(
    props: PostRef & {
      acknowledgeChanges?: boolean
      actor: MemberActor
      expectedUpdatedAt: Date
      now?: Date
      scheduledAt?: Date
    },
  ): Promise<SocialPostDto> {
    const { actor, socialPostId: id, workspaceId } = props
    const now = props.now ?? new Date()
    if (!props.acknowledgeChanges) {
      const [run] = await socialPostApprovalRepository.findRunFacts(
        { socialPostIds: [id], workspaceId },
        db,
      )
      const changed = run
        ? await factsChange(workspaceId, run.writtenFacts)
        : null
      if (changed) {
        throw changed
      }
    }
    await db.transaction(async (tx) => {
      const post = await socialPostRepository.lockForUpdate(
        { id, workspaceId },
        tx,
      )
      const from = post?.approvalState
      if (!(post && from) || from === "approved") {
        throw alreadyDecidedException()
      }
      // A slot that scheduling would refuse (less than its minimum lead away)
      // counts as passed, so the approver is asked for a new time instead of
      // getting a validation error.
      const slotAhead =
        from === "pending" &&
        post.approvalSlotAt !== null &&
        post.approvalSlotAt.getTime() >= now.getTime() + SCHEDULE_MIN_LEAD_MS
      const at = props.scheduledAt ?? (slotAhead ? post.approvalSlotAt : null)
      if (!at) {
        throw slotPassed()
      }
      // After the slot check: a decision that moved the post (the expiry job)
      // changes `updatedAt` too, and the approver is told about the slot then.
      if (post.updatedAt.getTime() !== props.expectedUpdatedAt.getTime()) {
        throw conflictException(
          "The post changed since it was read",
          SOCIAL_POST_CHANGED_MEANWHILE_CODE,
        )
      }
      await approveInTx(tx, { from, id, member: actor, workspaceId })
      const [first] = await socialPostSchedulingRepository.listForSchedule(
        { socialPostId: id, workspaceId },
        tx,
      )
      // The post is `approved` from here on, so the scheduling guard lets it
      // through; a refusal (content check, time window) rolls the decision back.
      const schedule = await socialPostScheduleService.prepare({
        caller: actor,
        now,
        plan: {
          scheduledAt: at,
          ...(first?.timezone ? { timezone: first.timezone } : {}),
        },
        workspaceId,
      })
      await schedule(tx, id)
    })
    const approved = await socialPostService.get({ id, workspaceId })
    await emitSocialPostChanged({
      socialPostId: id,
      status: approved.status,
      workspaceId,
    })
    return approved
  }

  /** Rejects a `pending` or `expired` post: it stays a draft and never publishes unless a member approves it again. */
  async reject(
    props: PostRef & { actor: MemberActor },
  ): Promise<SocialPostDto> {
    const { actor, socialPostId: id, workspaceId } = props
    await db.transaction(async (tx) => {
      const post = await socialPostRepository.lockForUpdate(
        { id, workspaceId },
        tx,
      )
      const from = post?.approvalState
      if (!(from === "pending" || from === "expired")) {
        throw alreadyDecidedException()
      }
      const moved = await applyApprovalTransition(tx, {
        decider: actor,
        from,
        id,
        to: "rejected",
        workspaceId,
      })
      if (!moved) {
        throw alreadyDecidedException()
      }
      await socialPostApprovalRepository.setRunOutcome(
        { outcome: "rejected", socialPostIds: [id], workspaceId },
        tx,
      )
    })
    await emitSocialPostChanged({
      socialPostId: id,
      status: "draft",
      workspaceId,
    })
    return await socialPostService.get({ id, workspaceId })
  }

  /**
   * Approves each post at its own slot, one transaction each, so a post that is
   * expired, invalid, changed or already decided is reported and the others
   * still go through. A post whose product changed needs `approve` with
   * `acknowledgeChanges`: it is not acknowledged here.
   */
  async approveMany(props: {
    actor: MemberActor
    now?: Date
    posts: readonly { id: string; updatedAt: Date }[]
    workspaceId: string
  }): Promise<ApprovalResult[]> {
    const results: ApprovalResult[] = []
    const seen = new Set<string>()
    for (const { id, updatedAt } of props.posts) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      try {
        await this.approve({
          actor: props.actor,
          expectedUpdatedAt: updatedAt,
          now: props.now,
          socialPostId: id,
          workspaceId: props.workspaceId,
        })
        results.push({ id, ok: true })
      } catch (error) {
        if (!(error instanceof ChatbotXException)) {
          throw error
        }
        results.push({ id, ok: false, reason: error.code })
      }
    }
    return results
  }

  /**
   * Moves up to `limit` pending posts whose slot has passed to `expired`, and
   * their runs to `expired`: one transaction, rows locked with `SKIP LOCKED`
   * on the partial index of pending posts, so a person deciding a post right
   * now wins and two runs never share a row. The posts stay drafts. Returns
   * how many moved; the caller repeats while a whole batch moved.
   */
  async expireOverdue(limit: number, now: Date = new Date()): Promise<number> {
    const expired = await db.transaction(async (tx) => {
      const rows = await socialPostApprovalRepository.lockOverdue(
        { limit, now },
        tx,
      )
      const done: { id: string; workspaceId: string }[] = []
      for (const row of rows) {
        const moved = await applyApprovalTransition(tx, {
          decider: { kind: "system" },
          from: "pending",
          id: row.id,
          to: "expired",
          workspaceId: row.workspaceId,
        })
        if (moved) {
          done.push(row)
        }
      }
      for (const workspaceId of new Set(done.map((row) => row.workspaceId))) {
        await socialPostApprovalRepository.setRunOutcome(
          {
            outcome: "expired",
            socialPostIds: done
              .filter((row) => row.workspaceId === workspaceId)
              .map((row) => row.id),
            workspaceId,
          },
          tx,
        )
      }
      return done
    })
    for (const row of expired) {
      await emitSocialPostChanged({
        socialPostId: row.id,
        status: "draft",
        workspaceId: row.workspaceId,
      })
    }
    return expired.length
  }

  /**
   * Refuses early, before anything is saved, a change `caller` may not make to
   * the post as it is now (403 `needsHumanApproval`). An unlocked read: the
   * locked check inside the write is the one that decides; this only keeps a
   * request that will be refused anyway from saving half of itself first.
   */
  async assertCallerMay(
    props: PostRef & { caller: PostCaller; change: PostChange },
  ): Promise<void> {
    const state = await socialPostApprovalRepository.findState(
      { id: props.socialPostId, workspaceId: props.workspaceId },
      db,
    )
    gateCaller(state, props.caller, props.change)
  }

  /**
   * After a member moved the planned time of a post waiting for approval (its
   * slot moved with it, in the write): the reminder follows the new slot. Does
   * nothing for a post that is not `pending`. Call it after the write committed.
   */
  async refreshReminder(props: PostRef): Promise<void> {
    await replaceApprovalReminder({
      ...props,
      currentSlot: async () =>
        (await socialPostApprovalRepository.findPending(props, db))?.slotAt ??
        null,
    })
  }

  /**
   * One page of the posts that wait for a person: `pending` (before their
   * slot) or `expired` (after it), soonest slot first. Read-only; keyset
   * paged on the slot and the id, so no page repeats or skips a row.
   */
  async listAwaiting(props: {
    cursor?: AwaitingApprovalCursor
    limit?: number
    state?: AwaitingApprovalState
    workspaceId: string
  }): Promise<AwaitingApprovalPage> {
    const limit = Math.min(
      Math.max(props.limit ?? SOCIAL_POST_PAGE_SIZE_DEFAULT, 1),
      SOCIAL_POST_PAGE_SIZE_MAX,
    )
    const rows = await socialPostApprovalRepository.listAwaiting(
      {
        cursor: props.cursor && {
          approvalSlotAt: props.cursor.approvalSlotAt,
          id: props.cursor.id,
        },
        limit,
        state: props.state ?? "pending",
        workspaceId: props.workspaceId,
      },
      db,
    )
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    const posts = await hydratePosts(props.workspaceId, page)
    // One read of the runs and one of the shop for the whole page, never one per post.
    const runs = await socialPostApprovalRepository.findRunFacts(
      {
        socialPostIds: posts.map((post) => post.id),
        workspaceId: props.workspaceId,
      },
      db,
    )
    const shop = await findStudioProductFacts(
      props.workspaceId,
      runs.map((row) => row.writtenFacts.productId),
    )
    const written = new Map(
      runs.map((row) => [row.socialPostId, row.writtenFacts]),
    )
    return {
      items: posts.map((post) => {
        const facts = written.get(post.id)
        return {
          ...post,
          factsChanged: facts
            ? factsDifference(facts, shop.get(facts.productId) ?? null)
            : null,
        }
      }),
      nextCursor:
        rows.length > limit && last?.approvalSlotAt
          ? { approvalSlotAt: last.approvalSlotAt, id: last.id }
          : undefined,
    }
  }

  /** The text and slot of a post that still waits for approval; `null` once it was decided or deleted (the pushes check this). */
  async findAwaiting(
    props: PostRef,
  ): Promise<{ slotAt: Date; text: string | null } | null> {
    return await socialPostApprovalRepository.findPending(props, db)
  }
}

export const socialPostApprovalService = new SocialPostApprovalService()
