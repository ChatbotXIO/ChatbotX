import type { ReactNode } from "react"

/** The frame of every step: a header, a scrolling body, a footer pinned to the bottom. */
export const GuidedScreen = ({
  children,
  footer,
  header,
}: {
  children: ReactNode
  footer?: ReactNode
  header: ReactNode
}) => (
  <div className="flex h-full min-h-0 flex-col">
    {header}
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-3 *:shrink-0">
      {children}
    </div>
    {footer ? (
      <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-card px-5 pt-3 pb-5">
        {footer}
      </div>
    ) : null}
  </div>
)

export const GuidedTitle = ({
  description,
  title,
}: {
  description?: string
  title: string
}) => (
  <div className="space-y-1 pt-1">
    <h2 className="font-bold text-2xl tracking-tight">{title}</h2>
    {description ? (
      <p className="text-[13px] text-muted-foreground">{description}</p>
    ) : null}
  </div>
)

/** The small uppercase label above a group. */
export const GroupLabel = ({
  children,
  id,
}: {
  children: ReactNode
  id?: string
}) => (
  <h3
    className="font-semibold text-muted-foreground text-xs uppercase tracking-wider"
    id={id}
  >
    {children}
  </h3>
)
