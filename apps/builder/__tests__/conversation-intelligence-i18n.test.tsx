// @vitest-environment node
import { NextIntlClientProvider, useTranslations } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"
import {
  reportHints,
  reportLabel,
  reportLabels,
} from "@/features/conversation-intelligence/components/report-labels"
import {
  commandKeys,
  commitmentStates,
  criteria,
  eventKey,
  findingCodes,
  outcomes,
  priorities,
  resolutionSources,
  sentiment,
  stateKeys,
  verdicts,
} from "@/features/conversation-intelligence/lib/labels"
import { messagesByLocale } from "@/i18n/messages"
import enMessages from "../messages/en.json"

// A label rendered from a code never shows the code itself.
const internalCodes = /\b[A-Z]+_[A-Z_]+\b|\bcompleted\b/u
const CODES_DIV = /<div id="codes">(.*?)<\/div>/su
const SERIES_DIV = /<div id="series">(.*?)<\/div>/su
const detected = {
  type: "DETECTED",
  sourceId: null,
  outcomeBefore: null,
  outcomeAfter: "UNRESOLVED",
} as const
function Labels() {
  const t = useTranslations("conversationIntelligence")
  const entries = [
    ...Object.values(commitmentStates),
    ...Object.values(commandKeys),
    ...Object.values(outcomes),
    ...Object.values(priorities),
    ...Object.values(stateKeys),
    ...Object.values(verdicts),
    ...Object.values(criteria),
    ...Object.values(findingCodes),
    ...Object.values(resolutionSources),
    ...Object.values(sentiment),
  ]
  const events = [
    eventKey(detected, "1"),
    eventKey({ ...detected, outcomeBefore: "UNRESOLVED" }, "1"),
    ...(
      [
        "CORRECT",
        "REOPEN",
        "MERGE",
        "SPLIT",
        "MOVE",
        "REVIEW",
        "VERIFY",
        "REOPEN_COMMITMENT",
      ] as const
    ).map((type) => eventKey({ ...detected, type, sourceId: "2" }, "1")),
    eventKey({ ...detected, type: "MERGE", sourceId: "1" }, "1"),
    eventKey({ ...detected, type: "CORRECT", outcomeAfter: "RESOLVED" }, "1"),
  ]
  return (
    <>
      <div id="codes">
        {entries.map((key) => t(key)).join(" ")}{" "}
        {events.map((key) => t(key)).join(" ")}{" "}
        {reportLabel(t, "O6", "WAITING_BUSINESS")}{" "}
        {reportLabel(t, "O7", "completed")} {reportLabel(t, "O7", "pending")}{" "}
        {reportLabel(t, "O7", "failed")} {reportLabel(t, "I9", "7d+")}{" "}
        {reportLabel(t, "B4", "BOT_LOOP")}
      </div>
      <div id="series">
        {reportLabel(t, "C5", "new")}|{reportLabel(t, "C5", "verified")}
      </div>
      <div id="text">
        {Object.values(reportLabels(t)).join(" ")}{" "}
        {Object.values(reportHints(t)).join(" ")}{" "}
        {t("events.statusChanged", {
          before: t(outcomes.UNRESOLVED),
          after: t(outcomes.RESOLVED),
        })}{" "}
        {t("minutes", { count: 5 })} {t("hours", { count: 1 })}{" "}
        {t("pointsChange", { value: "+5" })}{" "}
        {[
          "manage",
          "idleHint",
          "intentHint",
          "intentPlaceholder",
          "needsAttention",
          "priority",
          "insights",
          "history",
          "back",
          "conversationHistory",
          "conversation",
          "latestAnalysis",
          "historicalAnalysis",
          "stale",
          "issues",
          "openIssues",
          "resolvedIssues",
          "noOpenIssues",
          "closedIssues",
          "loadMoreIssues",
          "nextAction",
          "citedMessage",
          "evidenceUnavailable",
          "coverageIncomplete",
          "issueHistory",
          "commitments",
          "rootCauses",
          "improvements",
          "resolutionSource",
          "issueError",
          "targetIssue",
          "acceptMatch",
          "keepMatch",
          "reason",
          "events.ai",
          "events.system",
          "outcomesTab",
          "issuesTab",
          "businessInsights",
          "current",
          "vsPreviousPeriod",
          "changeNew",
          "comparisonUnavailable",
          "noMeasurements",
          "noRecords",
          "tryAnotherRange",
          "invalidRange",
          "fullscreen",
          "exportCsv",
          "reorder",
          "hideReport",
          "customize",
          "customizeHint",
          "addReport",
          "chartColors",
          "saveChanges",
          "restoreLayout",
          "restoreColors",
          "analysisCoverage",
          "customizeReports",
          "exportReports",
          "issueHistory",
          "outdated",
          "openSource",
          "exportFailed",
          "selectCommitments",
          "finding",
          "standaloneCommitments",
          "allIssues",
        ]
          .map((key) => t(key as "manage"))
          .join(" ")}
      </div>
    </>
  )
}
test.each(
  Object.entries(messagesByLocale),
)("renders Insights labels in %s without missing translations", (locale, messages) => {
  const onError = vi.fn()
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      onError={onError}
      timeZone="UTC"
    >
      <Labels />
    </NextIntlClientProvider>,
  )
  expect(onError).not.toHaveBeenCalled()
  const codes = CODES_DIV.exec(html)?.[1] ?? ""
  expect(codes).not.toBe("")
  expect(codes).not.toMatch(internalCodes)
  // Series codes of C5 are translated, not shown raw.
  const series = SERIES_DIV.exec(html)?.[1]
  expect(series).not.toBe("new|verified")
})

test("the feature keeps its product name in every locale", () => {
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const t = messages.conversationIntelligence as Record<string, string>
    expect({ locale, title: t.title }).toEqual({
      locale,
      title: "Conversation Intelligence",
    })
    // The toggle is an action, so it must not read as the feature name.
    expect({ locale, distinct: t.activation !== t.title }).toEqual({
      locale,
      distinct: true,
    })
    expect(t.workspacePolicyHint).toContain("Conversation Intelligence")
  }
})

test("every Insights string is translated in every locale", () => {
  const en = messagesByLocale.en.conversationIntelligence
  const flat = (value: unknown, prefix = ""): [string, string][] =>
    typeof value === "object" && value
      ? Object.entries(value).flatMap(([key, item]) =>
          flat(item, `${prefix}${key}.`),
        )
      : [[prefix.slice(0, -1), String(value)]]
  const english = new Map(flat(en))
  // Words that read the same in many languages.
  const shared = new Set([
    "AI",
    "Empathy",
    "Status",
    "System",
    "Professionalism",
  ])
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const local = new Map(flat(messages.conversationIntelligence))
    expect([...english.keys()].filter((key) => !local.has(key))).toEqual([])
    if (locale === "en") {
      continue
    }
    const untranslated = [
      "reports.O1",
      "reports.C7",
      "reportHints.O1",
      "criteria.ANSWER",
      "findingCodes.BOT_LOOP",
      "events.created",
      "resolutionSources.AI_INFERRED",
      "customizeHint",
      "idleHint",
    ].filter(
      (key) =>
        local.get(key) === english.get(key) &&
        !shared.has(local.get(key) ?? ""),
    )
    expect({ locale, untranslated }).toEqual({ locale, untranslated: [] })
  }
})

test("English strings match the product wording", () => {
  const t = enMessages.conversationIntelligence
  expect({
    manage: t.manage,
    idleHint: t.idleHint,
    minutes: t.minutes,
    hours: t.hours,
    needsAttention: t.needsAttention,
    priority: t.priority,
    unknown: t.unknown,
    partiallyResolved: t.partiallyResolved,
    waitingCustomer: t.waitingCustomer,
    pending: t.pending,
    stale: t.stale,
    nextAction: t.nextAction,
    openIssues: t.openIssues,
    splitIssue: t.splitIssue,
    moveIssue: t.moveIssue,
    acceptMatch: t.acceptMatch,
    keepMatch: t.keepMatch,
    reason: t.reason,
    citedMessage: t.citedMessage,
    current: t.current,
    invalidRange: t.invalidRange,
    intentHint: t.intentHint,
  }).toEqual({
    manage: "Manage",
    idleHint:
      "How long AI waits after the last message before automatically analyzing the conversation.",
    minutes: "{count, plural, one {# Minute} other {# Minutes}}",
    hours: "{count, plural, one {# Hour} other {# Hours}}",
    needsAttention: "Needs Attention",
    priority: "Attention Priority",
    unknown: "Unknown",
    partiallyResolved: "Partially Resolved",
    waitingCustomer: "Waiting Customer",
    pending: "Analysis pending — no current result available",
    stale: "New messages need analysis.",
    nextAction: "Next action",
    openIssues: "Current issues",
    splitIssue: "Split into a new issue",
    moveIssue: "Move to another issue",
    acceptMatch: "Accept suggested match",
    keepMatch: "Keep current issue",
    reason: "Reason for change",
    citedMessage: "Cited message",
    current: "Current state",
    invalidRange:
      "Choose a valid range of up to 90 days within the past two years.",
    intentHint:
      "The customer intents detected during the conversation. Separate values by a comma. Leave out names, order numbers and other customer details.",
  })
  expect(t.reports).toMatchObject({
    O1: "Analyzed conversations",
    O7: "Episode analysis coverage",
    I2: "Urgent-priority issues",
    C2: "Verified fulfilled commitments",
    C7: "Due today",
    C8: "Due in the next 7 days",
    B4: "AI-generated findings",
  })
  expect(t.criteria.NO_REPETITION).toBe("Unnecessary repetition")
  expect(t.verdicts.NOT_APPLICABLE).toBe("Not applicable")
  expect(t.findingCodes.POSSIBLE_INCORRECT_INFORMATION).toBe(
    "Possibly incorrect information",
  )
  expect(Object.keys(t.reportHints)).toHaveLength(28)
})
