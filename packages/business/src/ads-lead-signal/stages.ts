import type {
  AdsLeadSignalStage,
  AdsLeadStatus,
} from "@chatbotx.io/database/partials"

/** How long a signal waits before it is handed to a network: a status changed by mistake can be undone meanwhile. */
export const SIGNAL_UNDO_HOLD_MS = 60_000

const STAGE_OF_STATUS: Partial<Record<AdsLeadStatus, AdsLeadSignalStage>> = {
  qualified: "qualified",
  converted: "converted",
}

/** The stage a status change tells the network about; null for the statuses that send nothing. */
export const stageOfStatus = (
  status: AdsLeadStatus,
): AdsLeadSignalStage | null => STAGE_OF_STATUS[status] ?? null

const STAGE_RANK: Record<AdsLeadSignalStage, number> = {
  new: 0,
  qualified: 2,
  converted: 3,
}

const STATUS_RANK: Record<Exclude<AdsLeadStatus, "lost">, number> = {
  new: 0,
  inProgress: 1,
  qualified: 2,
  converted: 3,
}

/**
 * The stages a move to `status` takes back: going to an earlier status, or to `lost`, undoes the
 * stages above it that are still waiting; going forward keeps them.
 */
export const stagesUndoneBy = (status: AdsLeadStatus): AdsLeadSignalStage[] =>
  (Object.keys(STAGE_RANK) as AdsLeadSignalStage[]).filter(
    (stage) => status === "lost" || STAGE_RANK[stage] > STATUS_RANK[status],
  )
