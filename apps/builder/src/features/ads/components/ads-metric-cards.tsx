import { Card } from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"

export function MetricCard({
  hint,
  label,
  source,
  value,
}: {
  /** Why the value is not available, shown under it. */
  hint?: string
  label: string
  source: "facebook" | "conversations"
  value: React.ReactNode
}) {
  return (
    <Card
      className={cn(
        "min-w-0 gap-1 px-4 py-3",
        source === "facebook" &&
          "border-transparent bg-blue-50 dark:bg-blue-950/40",
      )}
    >
      <dt className="truncate text-muted-foreground text-sm" title={label}>
        {label}
      </dt>
      <dd className="font-semibold text-xl tabular-nums tracking-tight">
        {value}
        {hint ? (
          <span
            className="block truncate font-normal text-muted-foreground text-xs tracking-normal"
            title={hint}
          >
            {hint}
          </span>
        ) : null}
      </dd>
    </Card>
  )
}

export function CardGroup({
  children,
  note,
  swatch,
  title,
}: {
  children: React.ReactNode
  /** A line under the title, e.g. what the numbers leave out. */
  note?: string
  swatch: string
  title: string
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="flex items-center gap-2 font-semibold text-sm">
        <span aria-hidden="true" className={cn("size-3 rounded-sm", swatch)} />
        {title}
      </h2>
      {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
      <dl className="grid grid-cols-2 gap-2.5 md:grid-cols-4">{children}</dl>
    </section>
  )
}
