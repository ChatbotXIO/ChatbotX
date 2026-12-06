"use client"

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { ReactNode } from "react"
import { SectionError } from "./section-error"

type ConversionsDrawerProps = {
  title: ReactNode
  titleClassName?: string
  description: ReactNode
  onClose: () => void
  /** A link to nothing closes itself (the page falls back to the plain list). */
  isNotFound: boolean
  isPending: boolean
  /** The read failed, or ended with nothing to show. */
  isUnavailable: boolean
  onRetry: () => void
  /** What the failed read is called in the error card. */
  errorTitle: string
  /** Shown while the read is pending; two lines by default. */
  skeleton?: ReactNode
  bodyClassName?: string
  /** The loaded content; null while there is none. */
  children: ReactNode
}

/** The shell the event, import and destination drawers share: header, the pending skeleton, a Retry card when the read fails, then the content. */
export function ConversionsDrawer({
  title,
  titleClassName,
  description,
  onClose,
  isNotFound,
  isPending,
  isUnavailable,
  onRetry,
  errorTitle,
  skeleton,
  bodyClassName = "px-4 pb-6",
  children,
}: ConversionsDrawerProps) {
  if (isNotFound) {
    return null
  }
  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className={titleClassName}>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div className={`flex flex-col gap-5 ${bodyClassName}`}>
          {isPending
            ? (skeleton ?? (
                <>
                  <Skeleton className="h-8 w-40" />
                  <Skeleton className="h-24 w-full" />
                </>
              ))
            : null}
          {isUnavailable ? (
            <SectionError onRetry={onRetry} title={errorTitle} />
          ) : null}
          {children}
        </div>
      </SheetContent>
    </Sheet>
  )
}
