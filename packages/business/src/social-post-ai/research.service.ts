import { distributedStore } from "@chatbotx.io/redis"
import {
  type PostLanguage,
  resolvePostLanguage,
} from "@chatbotx.io/utils/post-language"
import { conflictException, notFoundException } from "../errors"
import { runGuardedAiCall } from "./service"
import {
  deadlineFor,
  guardOf,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"

/** How long a research result can be used by a draft. */
const RESEARCH_TTL_SECONDS = 24 * 60 * 60
/** One search call, and one more when its answer had nothing usable. */
const RESEARCH_CALLS = 2

export const RESEARCH_UNAVAILABLE_CODE = "researchUnavailable"

export type StudioResearchSource = { id: string; title: string; url: string }
export type StudioResearchFinding = { sourceIds: string[]; text: string }
export type StudioResearch = {
  findings: StudioResearchFinding[]
  sources: StudioResearchSource[]
}
export type StoredResearch = StudioResearch & { researchId: string }

/** The model calls research needs: whether the chosen AI can search, and the search. */
export type StudioResearchOps = {
  canResearch: boolean
  research: (input: {
    language: PostLanguage | null
    query: string
    signal: AbortSignal
  }) => Promise<StudioResearch>
}

const keyOf = (workspaceId: string, researchId: string) =>
  `postai:${workspaceId}:research:${researchId}`

/**
 * Web research before writing, only on the seller's request: one guarded paid
 * call through the workspace AI's own web search (an AI without one answers
 * 409 `researchUnavailable` before anything is paid). The findings are kept
 * 24 hours under the workspace, so a draft can use them by `researchId`; they
 * are untrusted web text and never the source of a product fact.
 */
class SocialPostResearchService {
  async research(props: {
    language?: string
    publishDestinationId: string
    query: string
    run: StudioRun<StudioResearchOps>
    workspaceId: string
  }): Promise<StoredResearch> {
    const profile = await studioProfileOf(props)
    const language = resolvePostLanguage({
      explicit: props.language,
      profile,
      sellerText: props.query,
    })
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(RESEARCH_CALLS),
      produce: async (ops, signal) => {
        if (!ops.canResearch) {
          throw conflictException(
            "No connected AI can search the web. Connect OpenAI, Claude or Gemini in Settings > Integrations.",
            RESEARCH_UNAVAILABLE_CODE,
          )
        }
        const found = await ops.research({
          language,
          query: props.query,
          signal,
        })
        const stored: StoredResearch = {
          ...found,
          researchId: crypto.randomUUID(),
        }
        await distributedStore.put(
          keyOf(props.workspaceId, stored.researchId),
          stored,
          RESEARCH_TTL_SECONDS,
        )
        return stored
      },
      request: {
        choice: props.run.choice,
        destination: props.publishDestinationId,
        language: props.language ?? null,
        op: "research",
        query: props.query,
      },
      workspaceId: props.workspaceId,
    })
  }

  /** A research result of this workspace; 404 when it expired or is another workspace's. */
  async find(props: {
    researchId: string
    workspaceId: string
  }): Promise<StoredResearch> {
    const stored = await distributedStore.get<StoredResearch>(
      keyOf(props.workspaceId, props.researchId),
    )
    if (!stored) {
      throw notFoundException(
        "Research not found. It is kept for 24 hours: search again.",
      )
    }
    return stored
  }
}

export const socialPostResearchService = new SocialPostResearchService()
