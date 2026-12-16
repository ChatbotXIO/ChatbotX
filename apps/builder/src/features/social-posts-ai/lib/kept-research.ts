import { z } from "zod"
import { researchResource } from "../schema"
import { readJson, writeJson, writeText } from "./browser-store"

/** The server forgets a search after a day (`RESEARCH_TTL_SECONDS`): an older one is searched again. */
const KEPT_MS = 24 * 60 * 60 * 1000

const keptResearchSchema = z.object({
  at: z.number(),
  /** The ids of the sources the seller left ticked. */
  kept: z.array(z.string()),
  query: z.string(),
  result: researchResource,
})

export type KeptResearch = Pick<
  z.output<typeof keptResearchSchema>,
  "kept" | "result"
>

const researchKey = (workspaceId: string) =>
  `posts-ai-prompt-research:${workspaceId}`

/** Keeps the last search with its sentence: it is paid for, and a reload must not lose it. `null` forgets it. */
export const rememberResearch = (
  workspaceId: string,
  query: string,
  research: KeptResearch | null,
): void => {
  if (research) {
    writeJson(researchKey(workspaceId), { ...research, at: Date.now(), query })
  } else {
    writeText(researchKey(workspaceId), null)
  }
}

/** The search kept for exactly this sentence, or `null`. */
export const readResearch = (
  workspaceId: string,
  query: string,
): KeptResearch | null => {
  const stored = readJson(researchKey(workspaceId), keptResearchSchema)
  return stored && stored.query === query && Date.now() - stored.at < KEPT_MS
    ? { kept: stored.kept, result: stored.result }
    : null
}
