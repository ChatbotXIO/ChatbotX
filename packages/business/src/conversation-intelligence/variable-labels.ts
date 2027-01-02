import type { intelligenceOutcome } from "@chatbotx.io/database/partials"

type Outcome = (typeof intelligenceOutcome.options)[number]

const LANGUAGE_SUBTAG = /[-_]/

// The builder's own wording (messages/<lang>.json → conversationIntelligence),
// so a message reads the same as the AI insights panel.
const OUTCOME_LABELS: Record<string, Record<Outcome, string>> = {
  en: {
    RESOLVED: "Resolved",
    PARTIALLY_RESOLVED: "Partially Resolved",
    UNRESOLVED: "Unresolved",
    WAITING_CUSTOMER: "Waiting Customer",
    WAITING_BUSINESS: "Waiting Business",
    ABANDONED: "Abandoned",
    UNKNOWN: "Unknown",
  },
  vi: {
    RESOLVED: "Đã giải quyết",
    PARTIALLY_RESOLVED: "Đã giải quyết một phần",
    UNRESOLVED: "Chưa giải quyết",
    WAITING_CUSTOMER: "Chờ khách hàng",
    WAITING_BUSINESS: "Chờ doanh nghiệp",
    ABANDONED: "Đã dừng trao đổi",
    UNKNOWN: "Không rõ",
  },
}

/**
 * `{{conversation_outcome}}` in the workspace language (primary subtag), like
 * `{{gender}}`: Vietnamese workspaces read Vietnamese, every other one English.
 */
export function intelligenceOutcomeLabel(
  language: string | null | undefined,
  outcome: Outcome,
) {
  const [subtag] = (language || "en").toLowerCase().split(LANGUAGE_SUBTAG)
  return (OUTCOME_LABELS[subtag ?? "en"] ?? OUTCOME_LABELS.en)[outcome]
}
