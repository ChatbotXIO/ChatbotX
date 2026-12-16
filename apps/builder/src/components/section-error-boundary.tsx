"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { catchError } from "next/error"
import { type ReactNode, Suspense } from "react"

type SectionErrorBoundaryProps = {
  /** Shown in place of the section when it fails to render. */
  fallback: ReactNode
  /** When set, the fallback gets a button with this label that re-runs the failed section. */
  retryLabel?: string
  children: ReactNode
}

// Next's own error boundary: unlike a hand-written one it lets `redirect()`
// and `notFound()` through.
const FallbackOnError = catchError(
  (
    {
      fallback,
      retryLabel,
    }: Pick<SectionErrorBoundaryProps, "fallback" | "retryLabel">,
    { retry },
  ) => {
    if (!retryLabel) {
      return fallback
    }
    return (
      <div className="flex flex-col items-start gap-3">
        {fallback}
        <Button onClick={retry} type="button" variant="outline">
          {retryLabel}
        </Button>
      </div>
    )
  },
)

/**
 * Keeps one failing section from taking the whole page down: a server
 * component inside that throws shows `fallback` where it was, and the rest of
 * the page stays. The `Suspense` is what lets server rendering hand the failed
 * section to the browser instead of failing the page; the error itself is
 * still logged by the server. With `retryLabel`, the fallback offers a button
 * that refreshes the route and renders the section again.
 */
export function SectionErrorBoundary({
  fallback,
  retryLabel,
  children,
}: SectionErrorBoundaryProps) {
  return (
    <FallbackOnError fallback={fallback} retryLabel={retryLabel}>
      <Suspense fallback={null}>{children}</Suspense>
    </FallbackOnError>
  )
}
