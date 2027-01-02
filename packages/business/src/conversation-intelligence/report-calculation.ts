import { stripReferenceMarkers } from "@chatbotx.io/database/partials"
import type { IntelligenceMetric } from "@chatbotx.io/database/repositories"
import {
  type IntelligenceReportCard,
  intelligenceReportCatalog,
} from "./report-catalog"

/** Roll up grouped counts, keeping the denominators for daily and whole-period rates separate. */
export function calculateIntelligenceReports(
  metrics: IntelligenceMetric[],
  current: boolean,
): IntelligenceReportCard[] {
  const byMetric = Map.groupBy(
    metrics.filter((row) => row.current === current),
    (row) => row.metric,
  )
  const rows = (id: string) => byMetric.get(id) ?? []
  const sum = (id: string, series?: string) =>
    rows(id).reduce(
      (n, row) => n + (!series || series === row.series ? row.value : 0),
      0,
    )
  const count = (id: string, label: string) =>
    rows(id).find((row) => row.label === label)?.value ?? 0
  const rate = (row?: IntelligenceMetric) =>
    row?.denominator ? (row.value * 100) / row.denominator : null
  const analyzed = sum("O6")
  const resolved = sum("O3")
  const pending = sum("C6")
  const open = sum("I8")
  const reported = sum("I7", "new")
  const detected = sum("C5", "new")
  const values = {
    O1: analyzed,
    O2: rate(rows("O2")[0]),
    O3: resolved,
    O4: rows("O4")[0]?.value ?? null,
    O5: rate(rows("O2")[0]),
    O6: analyzed,
    O7: sum("O7"),
    I1: open,
    I2: count("I8", "URGENT"),
    I3: count("I8", "HIGH"),
    I4: sum("I4"),
    I5: reported,
    I6: resolved,
    I7: reported,
    I8: open,
    I9: open,
    C1: detected,
    C2: sum("C5", "verified"),
    C3: pending,
    C4: sum("C4"),
    C5: detected,
    C6: pending,
    C7: sum("C7"),
    C8: sum("C8"),
    B1: analyzed,
    B2: analyzed,
    B3: reported,
    B4: sum("B4"),
  }
  const grouped = (id: "B1" | "B3") => {
    const totals = new Map<string, number>()
    for (const row of rows(id === "B1" ? "B2" : "B3")) {
      const label =
        id === "B1"
          ? (row.series ?? "UNKNOWN")
          : stripReferenceMarkers(row.label ?? "", "intent")
      totals.set(label, (totals.get(label) ?? 0) + row.value)
    }
    return [...totals].map(([label, value]) => ({ label, value, series: null }))
  }
  return intelligenceReportCatalog.map(([id, tab, unit, basis]) => {
    const breakdown =
      id === "B1" || id === "B3"
        ? grouped(id)
        : rows(id).flatMap((row) =>
            row.label === null
              ? []
              : [
                  {
                    label: row.label,
                    series: row.series,
                    value: id === "O5" ? rate(row) : row.value,
                  },
                ],
          )
    breakdown.sort((a, b) => {
      if (id === "B3" && a.value !== b.value) {
        return (b.value ?? 0) - (a.value ?? 0)
      }
      if ((id === "C5" || id === "I7") && a.series !== b.series) {
        return a.series === "new" ? -1 : 1
      }
      return (
        a.label.localeCompare(b.label) ||
        (a.series ?? "").localeCompare(b.series ?? "")
      )
    })
    return {
      id,
      tab,
      unit,
      basis,
      value: values[id],
      previous: null,
      rows: breakdown,
    }
  })
}
