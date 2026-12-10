"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { CheckIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { GuidedStep } from "../../lib/guided-flow-state"

const RAIL_STEPS = [1, 2, 3, 4, 5] as const satisfies readonly GuidedStep[]

/**
 * The guided flow's steps as a list on the left (from `md` up): the steps
 * already done can be opened again, the current one is marked, the next ones
 * wait. Locked while the AI is working.
 */
export const GuidedStepRail = ({
  current,
  locked,
  onSelect,
}: {
  current: GuidedStep
  locked: boolean
  onSelect: (step: GuidedStep) => void
}) => {
  const t = useTranslations("socialPostsAi.guided.rail")
  return (
    <nav
      aria-label={t("label")}
      className="hidden w-56 shrink-0 flex-col gap-1 border-e bg-muted/30 p-3 md:flex"
    >
      <ol className="flex flex-col gap-1">
        {RAIL_STEPS.map((step) => {
          const done = step < current
          const active = step === current
          return (
            <li key={step}>
              <button
                aria-current={active ? "step" : undefined}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-start text-sm transition-colors",
                  active && "bg-primary/10 font-semibold text-primary",
                  done && "text-foreground hover:bg-muted",
                  !(active || done) && "text-muted-foreground",
                  "disabled:cursor-default",
                )}
                disabled={locked || !done}
                onClick={() => onSelect(step)}
                type="button"
              >
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border font-medium text-xs",
                    active &&
                      "border-primary bg-primary text-primary-foreground",
                    done && "border-primary text-primary",
                  )}
                >
                  {done ? <CheckIcon aria-hidden className="size-3.5" /> : step}
                </span>
                {t(String(step) as `${GuidedStep}`)}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
