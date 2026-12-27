import { adsStagedChangeRepository } from "@chatbotx.io/database/repositories/ads-staged-change"
import type { AdsStagedChangeModel } from "@chatbotx.io/database/types"

/** What a write's answer means for the staged change it executed. */
export type WriteVerdict =
  | { kind: "applied" }
  | { kind: "retry"; code: string }
  | { kind: "failed"; code: string }

/** A refusal that sent nothing and can pass later or with the approver's confirmation: the change goes back to `pending`. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  "confirmSpendRequired",
  "throttled",
  "tooSoon",
  "providerUnavailable",
])

/** Outcomes that mean the network was sent the change (or may have been). */
const SENT_OUTCOMES: ReadonlySet<string> = new Set([
  "updated",
  "accepted",
  "created",
  "deleted",
  "unverified",
])

type AnsweredRow = { outcome?: unknown; code?: unknown }

const rowsOfOutput = (output: Record<string, unknown>): AnsweredRow[] => {
  if (Array.isArray(output.results)) {
    return output.results as AnsweredRow[]
  }
  return output.result && typeof output.result === "object"
    ? [output.result as AnsweredRow]
    : []
}

/**
 * Applied: something was sent (an `unverified` row may have been) or every row
 * already held its target. Retry: nothing was sent and every refusal is one a
 * later attempt can get past. Failed: any other refusal (`stale`, a guard
 * rail, the network's own), final for this staged change.
 */
export function verdictOfWrite(output: Record<string, unknown>): WriteVerdict {
  const rows = rowsOfOutput(output)
  if (
    rows.some((row) => SENT_OUTCOMES.has(String(row.outcome))) ||
    (rows.length > 0 && rows.every((row) => row.outcome === "unchanged"))
  ) {
    return { kind: "applied" }
  }
  const codes = rows.flatMap((row) =>
    row.outcome === "rejected" ? [String(row.code ?? "providerRejected")] : [],
  )
  const final = codes.find((code) => !RETRYABLE_CODES.has(code))
  if (final !== undefined) {
    return { kind: "failed", code: final }
  }
  return { kind: "retry", code: codes[0] ?? "providerUnavailable" }
}

/** Closes an `approving` change from its write's answer; null when it is no longer the decider's (another process closed it first). */
export async function settleAfterWrite(input: {
  row: AdsStagedChangeModel
  decider: { kind: "member" | "token"; id: string }
  output: Record<string, unknown>
  resultRequestId: string | null
}): Promise<AdsStagedChangeModel | null> {
  const { row, decider, output, resultRequestId } = input
  const verdict = verdictOfWrite(output)
  if (verdict.kind === "retry") {
    return await adsStagedChangeRepository.release({
      workspaceId: row.workspaceId,
      id: row.id,
      decider,
      attempts: row.attempts,
      resultCode: verdict.code,
    })
  }
  return await adsStagedChangeRepository.finish({
    workspaceId: row.workspaceId,
    id: row.id,
    decider,
    attempts: row.attempts,
    state: verdict.kind,
    resultRequestId,
    resultCode: verdict.kind === "failed" ? verdict.code : null,
    result: output,
  })
}
