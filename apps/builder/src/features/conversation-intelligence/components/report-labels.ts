import type { useTranslations } from "next-intl"
import {
  findingCodes,
  outcomes,
  priorities,
  sentiment,
  stateKeys,
} from "../lib/labels"

type Translator = ReturnType<typeof useTranslations<"conversationIntelligence">>

const labels = new Map(
  Object.entries({
    ...outcomes,
    ...priorities,
    ...stateKeys,
    ...sentiment,
    new: "newItems",
    verified: "verified",
    resolved: "resolved",
  } as const),
)
/** O7 columns: Analyzed / Pending / Failed. */
const o7Labels = new Map<
  string,
  "coverageAnalyzed" | "coveragePending" | "coverageFailed"
>([
  ["completed", "coverageAnalyzed"],
  ["pending", "coveragePending"],
  ["failed", "coverageFailed"],
])
const ages = new Map([
  ["<1d", "<1"],
  ["1–<3d", "1–<3"],
  ["3–<7d", "3–<7"],
  ["7d+", "7+"],
])
export function reportLabel(t: Translator, id: string, label: string) {
  if (id === "B4") {
    return label in findingCodes
      ? t(findingCodes[label as keyof typeof findingCodes])
      : label
  }
  if (id === "B3" || (id === "C6" && label !== "UNKNOWN")) {
    return label
  }
  const coverage = o7Labels.get(label)
  if (id === "O7" && coverage) {
    return t(coverage)
  }
  const days = ages.get(label)
  if (id === "I9" && days) {
    return t("days", { count: days })
  }
  const key = labels.get(label)
  return key ? t(key) : label
}
export function metricValue(
  value: number | null,
  unit: "hours" | "percent" | "count",
  format: (value: number) => string,
  hours: (value: number) => string,
) {
  if (value === null) {
    return "—"
  }
  const formatted = format(value)
  if (unit === "percent") {
    return `${formatted}%`
  }
  if (unit === "hours") {
    return hours(value)
  }
  return formatted
}

export function reportLabels(
  t: ReturnType<typeof useTranslations<"conversationIntelligence">>,
): Record<string, string> {
  return {
    O1: t("reports.O1"),
    O2: t("reports.O2"),
    O3: t("reports.O3"),
    O4: t("reports.O4"),
    O5: t("reports.O5"),
    O6: t("reports.O6"),
    O7: t("reports.O7"),
    I1: t("reports.I1"),
    I2: t("reports.I2"),
    I3: t("reports.I3"),
    I4: t("reports.I4"),
    I5: t("reports.I5"),
    I6: t("reports.I6"),
    I7: t("reports.I7"),
    I8: t("reports.I8"),
    I9: t("reports.I9"),
    C1: t("reports.C1"),
    C2: t("reports.C2"),
    C3: t("reports.C3"),
    C4: t("reports.C4"),
    C5: t("reports.C5"),
    C6: t("reports.C6"),
    C7: t("reports.C7"),
    C8: t("reports.C8"),
    B1: t("reports.B1"),
    B2: t("reports.B2"),
    B3: t("reports.B3"),
    B4: t("reports.B4"),
  }
}

/** One sentence per card on what it counts, shown next to its name. */
export function reportHints(
  t: ReturnType<typeof useTranslations<"conversationIntelligence">>,
): Record<string, string> {
  return {
    O1: t("reportHints.O1"),
    O2: t("reportHints.O2"),
    O3: t("reportHints.O3"),
    O4: t("reportHints.O4"),
    O5: t("reportHints.O5"),
    O6: t("reportHints.O6"),
    O7: t("reportHints.O7"),
    I1: t("reportHints.I1"),
    I2: t("reportHints.I2"),
    I3: t("reportHints.I3"),
    I4: t("reportHints.I4"),
    I5: t("reportHints.I5"),
    I6: t("reportHints.I6"),
    I7: t("reportHints.I7"),
    I8: t("reportHints.I8"),
    I9: t("reportHints.I9"),
    C1: t("reportHints.C1"),
    C2: t("reportHints.C2"),
    C3: t("reportHints.C3"),
    C4: t("reportHints.C4"),
    C5: t("reportHints.C5"),
    C6: t("reportHints.C6"),
    C7: t("reportHints.C7"),
    C8: t("reportHints.C8"),
    B1: t("reportHints.B1"),
    B2: t("reportHints.B2"),
    B3: t("reportHints.B3"),
    B4: t("reportHints.B4"),
  }
}
