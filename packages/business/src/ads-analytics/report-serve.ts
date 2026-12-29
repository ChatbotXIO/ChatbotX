import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { logger } from "../logger"
import {
  isPartialReport,
  withCoverageWarnings,
} from "./ad-performance-report-accounts"
import type { UnavailableFailure } from "./ad-performance-report-reads"
import type {
  AdPerformanceReportFailure,
  AdsLevel,
  ParsedReportRangeInput,
  ReportAdAccount,
} from "./ad-performance-report-schema"
import {
  type BuildOutcome,
  failed,
  findFreshSnapshot,
  findSnapshot,
  isFresh,
  runCoalesced,
  type SnapshotMeta,
  saveSnapshot,
} from "./ad-performance-snapshot-store"
import { mutationGenerationsOf } from "./mutation-generation"
import {
  accountScopeKeyOf,
  availableCurrenciesOf,
} from "./report-account-scope"
import type { ReportOpening } from "./report-opening"

type Failure = AdPerformanceReportFailure

/** A snapshot of a report; the account fields say whether it is partial. */
export type ReportSnapshot = SnapshotMeta & {
  accountsComplete?: false
  adAccounts?: ReportAdAccount[]
}

/** `staleFailure`: the temporary failure this older snapshot is served with. */
export type ServedReport<S> =
  | { snapshot: S; staleFailure?: UnavailableFailure }
  | { failure: Failure }

/** The accounts a scope reads: the one account, or every account of the currency group. */
export const accountIdsOf = (opening: ReportOpening): string[] =>
  opening.accountScope.kind === "account"
    ? [opening.accountScope.adAccountId]
    : opening.accountScope.accounts.map((account) => account.id)

/**
 * The key of one report's snapshot: `kind` keeps the reports (and the levels)
 * of one input apart, `fieldsVersion` makes snapshots of an old shape
 * unreachable, and the mutation generation of every account in the scope
 * (`mutation-generation.ts`) makes a snapshot built before one of our status
 * writes unreachable: its pointer, an explicit `snapshotId` of it and the
 * stale fallback all live under the old key. `readPlan` (the reports that may
 * read stored numbers) says which accounts the store answers: a snapshot built
 * from stored days is never served once the switch is off or the coverage is
 * gone, and the other way round.
 */
export const reportKeyHash = async (
  kind: "ad" | "daily" | `level:${AdsLevel}` | `level:${AdsLevel}:entities`,
  input: ParsedReportRangeInput,
  opening: ReportOpening,
  fieldsVersion: number,
  readPlan?: string,
): Promise<string> =>
  sha256Hex(
    JSON.stringify([
      kind,
      input.workspaceId,
      input.network,
      accountScopeKeyOf(opening.accountScope),
      input.from,
      input.to,
      input.conversationChannel ?? null,
      opening.inboxScope?.integrationIds ?? null,
      fieldsVersion,
      readPlan ?? null,
      opening.sources.sourcesFingerprint,
      await mutationGenerationsOf(input.network, accountIdsOf(opening)),
    ]),
  )

/** The fields every ready report shares: coverage, currencies, inboxes, age and warnings. */
export const readyReportTail = (
  snapshot: ReportSnapshot & { currency: string },
  opening: ReportOpening,
  staleFailure: UnavailableFailure | undefined,
) => ({
  ...(snapshot.adAccounts ? { adAccounts: snapshot.adAccounts } : {}),
  ...(snapshot.accountsComplete === false
    ? { accountsComplete: false as const }
    : {}),
  availableCurrencies: availableCurrenciesOf(
    opening.sources.accounts,
    snapshot.currency,
  ),
  ...(opening.inboxScope ? { inboxes: opening.inboxScope.inboxes } : {}),
  dataAsOf: snapshot.builtAt,
  isStale: staleFailure !== undefined,
  warnings: withCoverageWarnings(staleFailure, {
    isPartial: isPartialReport(snapshot),
    sources: opening.sources,
  }),
})

/**
 * The policy every report of an ad account shares: a fresh snapshot of the key
 * is served; else ONE coalesced build per key is stored and served; else, when the build failed temporarily and an
 * older snapshot exists, that one is served as stale with the reason.
 * `build` gets `hasStale`: an older complete snapshot exists, so a temporary
 * failure of one account should fail the build instead of leaving it out.
 * An unexpected error is `unavailable`.
 */
export async function serveCoalescedReport<S extends ReportSnapshot>(input: {
  workspaceId: string
  keyHash: string
  /** Serve this snapshot of the key (a later page of the same data) instead of its current one. */
  snapshotId?: string
  build: (hasStale: boolean) => Promise<BuildOutcome<S, Failure>>
}): Promise<ServedReport<S>> {
  const { workspaceId, keyHash } = input
  const found = await findSnapshot<S>({
    workspaceId,
    keyHash,
    snapshotId: input.snapshotId,
  })
  if (found && isFresh(found.builtAt, found.freshForMs)) {
    return { snapshot: found }
  }

  const outcome = await runCoalesced<S, Failure>({
    keyHash,
    readFresh: () => findFreshSnapshot<S>({ workspaceId, keyHash }),
    build: async () => {
      try {
        const built = await input.build(
          found !== null && !isPartialReport(found),
        )
        if (built.kind === "snapshot") {
          await saveSnapshot({ workspaceId, keyHash, snapshot: built.snapshot })
        }
        return built
      } catch (err) {
        logger.error({ err, workspaceId }, "Ad report build failed")
        return failed({ state: "unavailable", reason: "providerUnavailable" })
      }
    },
    onTimeout: { state: "unavailable", reason: "providerUnavailable" },
  })
  if (outcome.kind === "snapshot") {
    return { snapshot: outcome.snapshot }
  }
  const { failure } = outcome
  if (found && failure.state === "unavailable") {
    return { snapshot: found, staleFailure: failure }
  }
  return { failure }
}
