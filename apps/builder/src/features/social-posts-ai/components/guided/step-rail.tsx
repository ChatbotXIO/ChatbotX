"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { CheckIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { GuidedStep } from "../../lib/guided-flow-state"

const RAIL_STEPS = [1, 2, 3, 4, 5] as const satisfies readonly GuidedStep[]

/**
 * The guided flow's steps as a list on the left (from `md` up): every step
 * reached so far can be opened again, before or after the current one (going
 * back to step 1 does not lock steps 2 to 5), the current one is marked, the
 * steps not reached yet wait. Locked while the AI is working.
 */
export const GuidedStepRail = ({
  current,
  furthest,
  locked,
  onSelect,
}: {
  current: GuidedStep
  /** The furthest step reached (`furthestStep`). */
  furthest: GuidedStep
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
          const active = step === current
          const done = step <= furthest && !active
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
