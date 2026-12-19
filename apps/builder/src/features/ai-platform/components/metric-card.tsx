import { Card } from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"

/** One figure of a KPI row: label, value and an optional line under it. */
export function MetricCard({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string
  value: React.ReactNode
  hint?: React.ReactNode
  tone?: "default" | "warning"
}) {
  return (
    <Card
      className={cn(
        "gap-1 px-4 py-3",
        tone === "warning" &&
          "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40",
      )}
    >
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="font-semibold text-xl tabular-nums tracking-tight">
        {value}
        {hint ? (
          <span className="block font-normal text-muted-foreground text-xs tracking-normal">
            {hint}
          </span>
        ) : null}
      </dd>
    </Card>
  )
}

/** A responsive row of `MetricCard`s. */
export function MetricGrid({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <dl className={cn("grid grid-cols-2 gap-2.5 md:grid-cols-4", className)}>
      {children}
    </dl>
  )
}
