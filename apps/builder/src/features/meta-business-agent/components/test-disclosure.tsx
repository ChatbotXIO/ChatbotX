"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { ChevronDownIcon } from "lucide-react"
import type { ReactNode } from "react"

type TestDisclosureProps = {
  title: string
  isOpen: boolean
  onToggle: () => void
  children: ReactNode
}

/** A plain show/hide section: its body is not mounted while closed. */
export function TestDisclosure({
  title,
  isOpen,
  onToggle,
  children,
}: TestDisclosureProps) {
  return (
    <div className="flex flex-col gap-2">
      <Button
        aria-expanded={isOpen}
        className="h-auto justify-start gap-1 p-0 text-xs"
        onClick={onToggle}
        type="button"
        variant="link"
      >
        <ChevronDownIcon
          aria-hidden
          className={`size-3 ${isOpen ? "" : "-rotate-90 rtl:rotate-90"}`}
        />
        {title}
      </Button>
      {isOpen ? children : null}
    </div>
  )
}
