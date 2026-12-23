import type { SocialPostCreatedVia } from "@chatbotx.io/database/partials"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  ASSISTANT_MAX_CHARS,
  ASSISTANT_MAX_DRAFTS,
} from "@chatbotx.io/utils/post-assistant"
import { ChatbotXException, validationException } from "../errors"
import { logger } from "../logger"
import { messageUsageService } from "../message-usage/service"
import { publishDestinationService } from "../publish-destination/service"
import { emitSocialPostChanged } from "../social-post/notify"
import { socialPostService } from "../social-post/service"
import type { SocialPostDto } from "../social-post/types"
import { findWorkspaceTimezone } from "../social-post/workspace-timezone"
import { defaultSigner } from "./default-signer"
import { findWorkspaceDestinations, runGuardedAiCall } from "./service"
import {
  deadlineFor,
  guardOf,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"

/** Posts a list tool returns; the text of each is cut (`getPost` returns one whole, to be edited). */
const LIST_LIMIT = 20
const LIST_TEXT_CHARS = 300
/** The page profile a tool returns is cut to these sizes: the assistant gets the gist, not the whole profile. */
const PROFILE_TEXT_CHARS = 300
const PROFILE_QUESTIONS = 5
const PROFILE_INSTRUCTIONS = 10
/** Tool rounds of one answer (each round may be a paid call). */
export const ASSISTANT_MAX_STEPS = 6
/** Messages of the account's quota one answer costs, on top of the workspace's own AI. */
export const ASSISTANT_ANSWER_MESSAGE_COST = 1

export type AssistantMessage = { role: "assistant" | "user"; text: string }

/** A change the assistant suggests; nothing is changed until the seller applies it. */
export type AssistantProposalInput = {
  kind: "editText" | "schedule"
  scheduledAt?: string
  socialPostId: string
  text?: string
}
export type AssistantProposal = AssistantProposalInput & {
  /** The post's `updatedAt` when proposed: send it as `onlyIfUnchangedSince`. */
  updatedAt: string
}

type PostSummary = {
  id: string
  scheduledAt: string | null
  status: string
  text: string
  updatedAt: string
}

/**
 * What the assistant may do, every one scoped to the caller's workspace by the
 * service (the model never names a workspace): read destinations and posts,
 * and save a draft. Publishing, scheduling, editing and deleting are not tools.
 */
export type AssistantTools = {
  /** What the page is about and how it writes, plus the owner's standing instructions; `null` for a destination that is not this workspace's. */
  getPageProfile: (input: { destinationId: string }) => Promise<{
    aboutThePage: string
    commonQuestions: string[]
    language: string | null
    ownerInstructions: string[]
    voice: string
  } | null>
  getPost: (input: { id: string }) => Promise<PostSummary | null>
  listDestinations: () => Promise<
    { id: string; name: string; provider: string; state: string }[]
  >
  listPosts: (input: {
    search?: string
    status?: "draft" | "scheduled" | "published"
  }) => Promise<PostSummary[]>
  saveDraft: (input: {
    destinationIds: string[]
    text: string
  }) => Promise<{ socialPostId: string }>
}

export type StudioAssistantOps = {
  assistant: (input: {
    messages: AssistantMessage[]
    now: Date
    signal: AbortSignal
    timezone: string
    tools: AssistantTools
  }) => Promise<{ proposals: AssistantProposalInput[]; reply: string }>
}

export type AssistantResult = {
  draftIds: string[]
  proposals: AssistantProposal[]
  reply: string
}

/** A post that is not this workspace's (or none): the one error the tools read as "no such post". */
const isNotFound = (error: unknown): boolean =>
  error instanceof ChatbotXException && error.httpStatusCode === 404

const summaryOf = (
  post: SocialPostDto,
  maxChars: number = LIST_TEXT_CHARS,
): PostSummary => ({
  id: post.id,
  scheduledAt: post.scheduledAt?.toISOString() ?? null,
  status: post.status,
  text: (post.text ?? "").slice(0, maxChars),
  updatedAt: post.updatedAt.toISOString(),
})

/**
 * Counts an answer the person gets; a failed one costs nothing. Never throws:
 * the answer is ready and its model call is paid, so an uncounted message is
 * better than a lost answer.
 */
const chargeAnswer = async (workspaceId: string): Promise<void> => {
  try {
    await messageUsageService.charge({
      count: ASSISTANT_ANSWER_MESSAGE_COST,
      workspaceId,
    })
  } catch (error) {
    logger.error(
      { err: toLogSafeError(error), workspaceId },
      "posts assistant: the answer was not counted against the message quota",
    )
  }
}

/**
 * The posts assistant: one guarded call (with a few tool rounds) that answers
 * the visible conversation. It reads through the same services as the public
 * procedures, with the caller's workspace as plain data; it may save drafts,
 * and anything else (a time, a new text) comes back as a proposal the seller
 * confirms in the UI. Stateless: no conversation is stored.
 */
class SocialPostAssistantService {
  async reply(props: {
    author: { createdById: string | null; createdVia: SocialPostCreatedVia }
    messages: AssistantMessage[]
    now?: Date
    run: StudioRun<StudioAssistantOps>
    workspaceId: string
  }): Promise<AssistantResult> {
    const { workspaceId } = props
    const total = props.messages.reduce(
      (sum, message) => sum + message.text.length,
      0,
    )
    if (total > ASSISTANT_MAX_CHARS) {
      throw validationException(
        "messages",
        `The conversation is longer than ${ASSISTANT_MAX_CHARS} characters.`,
      )
    }
    const timezone = await findWorkspaceTimezone(workspaceId)
    const now = props.now ?? new Date()
    return await runGuardedAiCall({
      ...guardOf(props.run),
      prepare: async (hooks) => {
        // Before anything is paid for; a replayed answer never gets here.
        await messageUsageService.assertRoom(
          workspaceId,
          ASSISTANT_ANSWER_MESSAGE_COST,
        )
        return await props.run.prepare(hooks)
      },
      deadlineSeconds: deadlineFor(ASSISTANT_MAX_STEPS),
      produce: async (ops, signal) => {
        const draftIds: string[] = []
        const tools = this.toolsFor({
          author: props.author,
          draftIds,
          workspaceId,
        })
        const answer = await ops.assistant({
          messages: props.messages,
          now,
          signal,
          timezone,
          tools,
        })
        const proposals = await this.checkedProposals({
          now,
          proposals: answer.proposals,
          workspaceId,
        })
        await chargeAnswer(workspaceId)
        return { draftIds, proposals, reply: answer.reply }
      },
      request: { messages: props.messages, op: "assistant" },
      workspaceId,
    })
  }

  private toolsFor(props: {
    author: { createdById: string | null; createdVia: SocialPostCreatedVia }
    draftIds: string[]
    workspaceId: string
  }): AssistantTools {
    const { workspaceId } = props
    // Slots taken before the first await: the tool calls of one step run at
    // the same time, so counting saved drafts alone lets them all pass.
    let taken = 0
    return {
      getPageProfile: async ({ destinationId }) => {
        try {
          await findWorkspaceDestinations({
            field: "destinationId",
            ids: [destinationId],
            workspaceId,
          })
        } catch (error) {
          // Another workspace's destination or none: the same answer, nothing leaks.
          if (
            error instanceof ChatbotXException &&
            error.code === "validation"
          ) {
            return null
          }
          throw error
        }
        const profile = await studioProfileOf({
          publishDestinationId: destinationId,
          workspaceId,
        })
        return {
          aboutThePage: profile.sells.value.slice(0, PROFILE_TEXT_CHARS),
          commonQuestions: profile.commonQuestions.value.slice(
            0,
            PROFILE_QUESTIONS,
          ),
          language: profile.language,
          ownerInstructions: (profile.instructions ?? []).slice(
            0,
            PROFILE_INSTRUCTIONS,
          ),
          voice: profile.voice.value.slice(0, PROFILE_TEXT_CHARS),
        }
      },
      getPost: async ({ id }) => {
        try {
          // Whole: an edit proposed from a cut text would drop the rest of the post.
          const found = await socialPostService.get({ id, workspaceId })
          return summaryOf(found, Number.POSITIVE_INFINITY)
        } catch (error) {
          // Another workspace's post or none: the same answer, nothing leaks.
          if (isNotFound(error)) {
            return null
          }
          throw error
        }
      },
      listDestinations: async () => {
        const { destinations } = await publishDestinationService.list({
          connectedOnly: true,
          workspaceId,
        })
        return destinations.map((destination) => ({
          id: destination.id,
          name: destination.name ?? "",
          provider: destination.provider,
          state: destination.state,
        }))
      },
      listPosts: async ({ search, status }) => {
        const page = await socialPostService.list({
          filters: {
            search: search?.trim() || undefined,
            statuses: status ? [status] : undefined,
          },
          limit: LIST_LIMIT,
          workspaceId,
        })
        return page.items.map(summaryOf)
      },
      saveDraft: async ({ destinationIds, text }) => {
        if (taken >= ASSISTANT_MAX_DRAFTS) {
          throw validationException(
            "drafts",
            `At most ${ASSISTANT_MAX_DRAFTS} drafts per answer.`,
          )
        }
        taken += 1
        let post: SocialPostDto
        try {
          await findWorkspaceDestinations({
            field: "destinationIds",
            ids: destinationIds,
            workspaceId,
          })
          // A draft starts like any new post: with the default signature.
          const sign = await defaultSigner(workspaceId)
          post = await socialPostService.create({
            createdById: props.author.createdById,
            createdVia: props.author.createdVia,
            media: [],
            targets: destinationIds.map((destinationId) => ({
              destinationId,
            })),
            text: sign(text),
            workspaceId,
          })
        } catch (error) {
          // Nothing was saved: the slot is free again.
          taken -= 1
          throw error
        }
        props.draftIds.push(post.id)
        await emitSocialPostChanged({
          socialPostId: post.id,
          status: post.status,
          workspaceId,
        })
        return { socialPostId: post.id }
      },
    }
  }

  /**
   * The proposals that name a post of this workspace and a usable change, each
   * with the post's `updatedAt` now, so applying it later never overwrites an
   * edit made in between (409 `socialPostChangedMeanwhile`).
   */
  private async checkedProposals(props: {
    now: Date
    proposals: AssistantProposalInput[]
    workspaceId: string
  }): Promise<AssistantProposal[]> {
    const checked: AssistantProposal[] = []
    for (const proposal of props.proposals) {
      const usable =
        proposal.kind === "schedule"
          ? Boolean(
              proposal.scheduledAt &&
                new Date(proposal.scheduledAt).getTime() > props.now.getTime(),
            )
          : Boolean(proposal.text?.trim())
      if (!usable) {
        continue
      }
      try {
        const post = await socialPostService.get({
          id: proposal.socialPostId,
          workspaceId: props.workspaceId,
        })
        checked.push({ ...proposal, updatedAt: post.updatedAt.toISOString() })
      } catch (error) {
        // A post that is not this workspace's is never proposed.
        if (!isNotFound(error)) {
          throw error
        }
      }
    }
    return checked
  }
}

export const socialPostAssistantService = new SocialPostAssistantService()
