"use client"
import { isRootCause } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  ArrowLeft,
  ChartColumn,
  ChevronRight,
  Handshake,
  Lightbulb,
  ListChecks,
  type LucideIcon,
  Smile,
  Tags,
  TriangleAlert,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { criteria, findingCodes, sentiment, verdicts } from "../lib/labels"
import type { IntelligenceResource } from "../schema/resource"
import { EvidenceLinks } from "./evidence-links"
import { OutcomeChip, PriorityChip, priorityBar } from "./issue-chips"

type Analysis = NonNullable<IntelligenceResource["analysis"]>
type Details = NonNullable<Analysis["details"]>
type Sentiment = Details["sentiment"]

/** The analysis sections that open in place of the panel, in display order. */
export type AnalysisSection =
  | "intents"
  | "findings"
  | "commitments"
  | "improvements"
  | "topics"
  | "evaluations"

const sectionLabel =
  "font-medium text-[11px] text-muted-foreground uppercase tracking-wide"

/** Pass green, Fail red; a criterion that could not be judged stays neutral. */
const verdictTone = {
  PASS: {
    bar: "border-s-emerald-500",
    chip: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
  FAIL: {
    bar: "border-s-red-500",
    chip: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  },
  NOT_APPLICABLE: {
    bar: "border-s-slate-300 dark:border-s-slate-600",
    chip: "bg-muted text-muted-foreground",
  },
  INSUFFICIENT_EVIDENCE: {
    bar: "border-s-slate-300 dark:border-s-slate-600",
    chip: "bg-muted text-muted-foreground",
  },
} as const satisfies Record<
  Details["evaluations"][number]["result"],
  { bar: string; chip: string }
>

const sentimentTone = {
  POSITIVE: "text-emerald-700 dark:text-emerald-400",
  NEGATIVE: "text-red-600 dark:text-red-400",
  MIXED: "text-amber-700 dark:text-amber-400",
  NEUTRAL: "text-muted-foreground",
  UNKNOWN: "text-muted-foreground",
} as const satisfies Record<Sentiment, string>

type Row = {
  key: AnalysisSection
  icon: LucideIcon
  title: string
  count: number
  /** Shown before the count, e.g. failed evaluations. */
  extra?: ReactNode
  content: ReactNode
}

export function AnalysisDetails({
  analysis,
  workspaceId,
  conversationId,
  section,
  onSection,
}: {
  analysis: Analysis
  workspaceId: string
  conversationId: string
  /** The open section; the panel hides everything else meanwhile. */
  section: AnalysisSection | null
  onSection: (section: AnalysisSection | null) => void
}) {
  const t = useTranslations("conversationIntelligence")
  const rows = useRef(new Map<AnalysisSection, HTMLButtonElement>())
  const [recent, setRecent] = useState<AnalysisSection | null>(null)
  const previous = useRef(section)
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (section) {
      setRecent(section)
      back.current?.focus()
    } else if (previous.current) {
      rows.current.get(previous.current)?.focus()
    }
    previous.current = section
    if (section) {
      return
    }
    // The tint only marks where the user came back to; fade it out shortly.
    const timer = setTimeout(() => setRecent(null), 2500)
    return () => clearTimeout(timer)
  }, [section])
  const details = analysis.details
  const evidence = { analysisId: analysis.id, workspaceId, conversationId }
  const intents = analysis.output.intents
  const renderFinding = (finding: Details["findings"][number]) => (
    <li
      className={cn("space-y-2 border-s-4 ps-3", priorityBar[finding.priority])}
      key={JSON.stringify([finding.code, finding.reason, finding.refs])}
    >
      <p className="font-medium">{finding.title}</p>
      <div className="flex flex-wrap items-center gap-1">
        <Badge variant="outline">{t(findingCodes[finding.code])}</Badge>
        <PriorityChip priority={finding.priority} />
      </div>
      <p className="text-muted-foreground">{finding.reason}</p>
      {finding.suggestedAction && (
        <p className="rounded-md bg-muted/60 p-2">{finding.suggestedAction}</p>
      )}
      <EvidenceLinks {...evidence} refs={finding.refs} />
    </li>
  )
  const list = (children: ReactNode) => (
    <ul className="space-y-4">{children}</ul>
  )
  const rootCauses = details?.findings.filter((f) => isRootCause(f.code)) ?? []
  const findings = details?.findings.filter((f) => !isRootCause(f.code)) ?? []
  const fails =
    details?.evaluations.filter((item) => item.result === "FAIL").length ?? 0
  const sections: Row[] = [
    {
      key: "intents",
      icon: ListChecks,
      title: t("intents"),
      count: intents.length,
      content: list(
        intents.map((intent) => (
          <li
            className="space-y-1.5 border-s-2 ps-3"
            key={`${intent.label}-${intent.refs.join("-")}`}
          >
            <p className="font-medium">{intent.label}</p>
            <p>{intent.description}</p>
            <OutcomeChip outcome={intent.outcome} />
            <EvidenceLinks {...evidence} refs={intent.refs} />
          </li>
        )),
      ),
    },
  ]
  if (details) {
    sections.push(
      {
        key: "findings",
        icon: TriangleAlert,
        title: t("findings"),
        count: details.findings.length,
        // Root causes are findings too: listed first, under their own label.
        content: (
          <div className="space-y-4">
            {!!rootCauses.length && (
              <>
                <p className={sectionLabel}>
                  {t("rootCauses")} · {rootCauses.length}
                </p>
                {list(rootCauses.map(renderFinding))}
              </>
            )}
            {!!findings.length && (
              <>
                {!!rootCauses.length && (
                  <p className={cn(sectionLabel, "border-t pt-3")}>
                    {t("findings")} · {findings.length}
                  </p>
                )}
                {list(findings.map(renderFinding))}
              </>
            )}
          </div>
        ),
      },
      {
        key: "commitments",
        icon: Handshake,
        title: t("commitments"),
        count: details.commitments.length,
        content: list(
          details.commitments.map((item) => (
            <li
              className="space-y-1 border-s-2 border-s-sky-400 ps-3"
              key={JSON.stringify([item.key, item.refs, item.description])}
            >
              <p>{item.description}</p>
              {item.responsibleParty && (
                <p className="text-muted-foreground text-xs">
                  {item.responsibleParty}
                </p>
              )}
              <EvidenceLinks {...evidence} refs={item.refs} />
            </li>
          )),
        ),
      },
      {
        key: "improvements",
        icon: Lightbulb,
        title: t("improvements"),
        count: details.improvements.length,
        content: list(
          details.improvements.map((item) => (
            <li
              className="space-y-1 border-s-2 ps-3"
              key={JSON.stringify([item.suggestion, item.refs])}
            >
              <p>{item.suggestion}</p>
              <EvidenceLinks {...evidence} refs={item.refs} />
            </li>
          )),
        ),
      },
      {
        key: "topics",
        icon: Tags,
        title: t("topics"),
        count: details.topics.length,
        content: (
          <div className="flex flex-wrap gap-1.5">
            {details.topics.map((topic) => (
              <Badge key={topic} variant="secondary">
                {topic}
              </Badge>
            ))}
          </div>
        ),
      },
    )
    if (details.evaluations.length) {
      sections.push({
        key: "evaluations",
        icon: ChartColumn,
        title: t("evaluations"),
        count: details.evaluations.length,
        extra: fails > 0 && (
          <span className="rounded bg-red-50 px-1.5 py-0.5 font-medium text-red-700 text-xs dark:bg-red-950/40 dark:text-red-300">
            {fails} {t("verdicts.FAIL")}
          </span>
        ),
        content: list(
          details.evaluations.map((item) => (
            <li
              className={cn(
                "space-y-1.5 border-s-4 ps-3",
                verdictTone[item.result].bar,
              )}
              key={JSON.stringify([
                item.kind,
                item.participant,
                item.criterionKey,
                item.refs,
              ])}
            >
              <p className="font-medium">
                {item.participant} · {t(criteria[item.criterionKey])}
              </p>
              <span
                className={cn(
                  "inline-flex rounded px-1.5 py-0.5 font-medium text-xs",
                  verdictTone[item.result].chip,
                )}
              >
                {t(verdicts[item.result])}
              </span>
              <p>{item.assessment}</p>
              <EvidenceLinks {...evidence} refs={item.refs} />
            </li>
          )),
        ),
      })
    }
  }
  const open = sections.find((row) => row.key === section)
  if (open) {
    const Icon = open.icon
    return (
      <div className="min-w-0 space-y-3 border-t pt-2">
        <Button
          className="-ms-2 font-medium text-primary hover:bg-primary/10 hover:text-primary"
          onClick={() => onSection(null)}
          ref={back}
          size="sm"
          variant="ghost"
        >
          <ArrowLeft aria-hidden className="rtl:rotate-180" />
          {t("back")}
        </Button>
        <h4 className="flex items-center gap-2 font-semibold text-base">
          <Icon aria-hidden className="size-4 text-muted-foreground" />
          <span className="flex-1">{open.title}</span>
          {open.extra}
          <span className="text-muted-foreground tabular-nums">
            {open.count}
          </span>
        </h4>
        <div className="[overflow-wrap:anywhere]">{open.content}</div>
      </div>
    )
  }
  const sentimentRow = details && (
    <li className="flex items-center gap-2 px-3 py-3" key="sentiment">
      <Smile aria-hidden className="size-4 text-muted-foreground" />
      <span className="flex-1">{t("sentiment")}</span>
      <span className={cn("font-medium", sentimentTone[details.sentiment])}>
        {t(sentiment[details.sentiment])}
      </span>
    </li>
  )
  return (
    <ul className="divide-y border-t">
      {sections.map((row) => {
        const Icon = row.icon
        const item = (
          <li key={row.key}>
            <Button
              className={cn(
                "h-auto w-full justify-start gap-2 rounded-none px-3 py-3 font-normal hover:bg-muted/60 has-[>svg]:px-3",
                recent === row.key &&
                  "bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-950/30 dark:hover:bg-amber-950/50",
              )}
              disabled={row.count === 0}
              onClick={() => onSection(row.key)}
              ref={(node) => {
                if (node) {
                  rows.current.set(row.key, node)
                } else {
                  rows.current.delete(row.key)
                }
              }}
              variant="ghost"
            >
              <Icon aria-hidden className="text-muted-foreground" />
              <span className="flex-1 text-start">{row.title}</span>
              {row.extra}
              <span className="text-muted-foreground tabular-nums">
                {row.count}
              </span>
              <ChevronRight
                aria-hidden
                className="text-muted-foreground rtl:rotate-180"
              />
            </Button>
          </li>
        )
        // Sentiment has a single value, shown on its row, after Improvements.
        return row.key === "improvements" ? [item, sentimentRow] : item
      })}
    </ul>
  )
}
