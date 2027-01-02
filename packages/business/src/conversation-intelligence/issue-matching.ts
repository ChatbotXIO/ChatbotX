import { type IssueCandidate, issueGroup } from "@chatbotx.io/database/partials"
import type { CustomerIssueModel } from "@chatbotx.io/database/types"

export const normalizeIssueKey = (key: string) =>
  key.normalize("NFC").trim().toLocaleLowerCase("en")
/** Identity of a problem without a business key: the model's own key. */
export const candidateIdentity = (key: string) =>
  JSON.stringify(["CANDIDATE", normalizeIssueKey(key)])
// A business key (order ID) identifies the problem; the intent label is only a hint.
export function issueIdentity(candidate: IssueCandidate) {
  const businessKey =
    candidate.businessKey && normalizeIssueKey(candidate.businessKey)
  return businessKey
    ? JSON.stringify(["BUSINESS", businessKey])
    : candidateIdentity(candidate.key)
}

/** The order ID of an identity from `issueIdentity`, or null for the model's own key. */
export function businessKeyOf(identity: string) {
  const parsed: unknown = JSON.parse(identity)
  return Array.isArray(parsed) &&
    parsed[0] === "BUSINESS" &&
    typeof parsed[1] === "string"
    ? parsed[1]
    : null
}

/**
 * A topic alone is never enough to merge two orders. The one issue that stands
 * for the business key matches whatever the intent label; several remain a
 * review proposal.
 */
export function matchCustomerIssue(
  candidate: IssueCandidate,
  found: {
    /** Issues that stand for the candidate's business key. */
    holders: CustomerIssueModel[]
    /** An open issue that may be the same problem. */
    proposal: CustomerIssueModel | null
  },
) {
  const [holder] = found.holders
  if (holder && found.holders.length === 1) {
    return { match: holder, proposal: undefined }
  }
  const businessKey = candidate.businessKey
    ? normalizeIssueKey(candidate.businessKey)
    : null
  const { proposal } = found
  const comparable =
    proposal &&
    issueGroup(proposal) === "OPEN" &&
    (!(businessKey && proposal.businessKey) ||
      proposal.businessKey === businessKey)
  return { match: undefined, proposal: comparable ? proposal : undefined }
}
